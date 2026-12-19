#!/bin/sh
# Opt-in proof, not CI or deployment. Requires preinstalled Wrangler on macOS.
set -eu
fail() { printf '%s\n' "$*" >&2; exit 1; }
[ "$(uname -s)" = Darwin ] && [ -x /usr/bin/sandbox-exec ] || fail "macOS with sandbox-exec is required."
node_path=$(command -v node) || fail "Node is not installed."
wrangler_path=$(command -v wrangler) || fail "Wrangler is not installed."
# Resolve symlinks with the system Perl in a clean environment. Neither Node
# nor package JavaScript is executed before the network/filesystem sandbox.
resolve() {
  /usr/bin/env -i /usr/bin/perl -MCwd=abs_path -e '
    my $p = abs_path($ARGV[0]) or die "Could not resolve executable path\n";
    print "$p\n";
  ' "$1"
}
case "$node_path:$wrangler_path" in
  /*:/*) ;;
  *) fail "Node and Wrangler must resolve to absolute executable paths." ;;
esac
node_bin=$(resolve "$node_path") || fail "Cannot resolve installed Node."
wrangler_js=$(resolve "$wrangler_path") || fail "Cannot resolve installed Wrangler."
case "$node_bin" in */bin/node) ;; *) fail "Unexpected Node installation structure." ;; esac
case "$wrangler_js" in */wrangler/bin/wrangler.js) ;; *) fail "Unexpected Wrangler installation structure." ;; esac
[ -x "$node_bin" ] && [ -f "$wrangler_js" ] || fail "Missing Node or Wrangler entry point."
node_dir=${node_bin%/*}
node_root=$(cd "$node_dir/.." && /bin/pwd -P)
wrangler_root=$(cd "${wrangler_js%/*}/.." && /bin/pwd -P)
caller_home=$(cd "$HOME" && /bin/pwd -P)
fixture=$(cd "$(dirname "$0")" && /bin/pwd -P)
scratch=$(/usr/bin/mktemp -d /tmp/sl003-local-d1.XXXXXXXX)
trap 'rm -rf "$scratch"' 0
trap 'exit 130' INT
trap 'exit 143' TERM
d=$(cd "$scratch" && /bin/pwd -P)
mkdir -m 700 "$d/home" "$d/cache" "$d/tmp" "$d/source" "$d/restored"
cp "$fixture/schema.sql" "$fixture/grant.sql" "$fixture/local-d1.mjs" "$d/"
cat > "$d/local-only.sb" <<'SBPL'
(version 1)
(allow default)
(deny network*)
(allow network-bind (local ip "localhost:*"))
(allow network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))
(deny file-write*)
(allow file-write* (subpath (param "POC_DIR")))
(allow file-write* (literal "/dev/null"))
(deny file-read* (subpath (param "CALLER_HOME")))
; Node resolves symlink ancestors by stat; home file contents remain denied.
(allow file-read-metadata (subpath (param "CALLER_HOME")))
(allow file-read* (subpath (param "NODE_ROOT")))
(allow file-read* (subpath (param "WRANGLER_ROOT")))
SBPL
cat > "$d/source/wrangler.toml" <<'TOML'
name = "sl003-local-fixture"
compatibility_date = "2026-02-05"
workers_dev = false
send_metrics = false
[[d1_databases]]
binding = "DB"
database_name = "sl003-fixture"
database_id = "00000000-0000-4000-8000-000000000001"
TOML
cp "$d/source/wrangler.toml" "$d/restored/wrangler.toml"
cp "$d/schema.sql" "$d/source/seed.sql"
cat >> "$d/source/seed.sql" <<'SQL'
INSERT INTO domains VALUES ('public', 'short.test', 1), ('other', 'other.test', 1);
WITH RECURSIVE seq(i) AS (VALUES (0) UNION ALL SELECT i+1 FROM seq WHERE i<9999)
INSERT INTO links SELECT CAST(i AS TEXT),1,'active',printf('https://target.test/%d',i),NULL,NULL FROM seq;
WITH RECURSIVE seq(i) AS (VALUES (0) UNION ALL SELECT i+1 FROM seq WHERE i<9999)
INSERT INTO public_urls SELECT CAST(i AS TEXT),CAST(i AS TEXT),'public',printf('demo%05d',i),1,1,NULL FROM seq;
INSERT INTO link_versions SELECT id,revision,status FROM links;
INSERT INTO link_usage_limits VALUES ('0',10,10);
UPDATE links SET revision=2,status='deleted' WHERE id='1' AND revision=1;
UPDATE public_urls SET enabled=0,deleted_at=1 WHERE id='1';
SQL
cat > "$d/restore.sh" <<'SCRIPT'
#!/bin/sh
set -eu
d=$1
node=$2
wrangler=$3
wrangler_root=$4
mf=$("$node" -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const root = process.argv[1];
  const pkg = JSON.parse(fs.readFileSync(path.join(root,"package.json"),"utf8"));
  if (pkg.name !== "wrangler" || !pkg.dependencies?.miniflare) throw new Error("Expected installed Wrangler with bundled Miniflare");
  const entry = fs.realpathSync(require.resolve("miniflare", {paths:[root]}));
  if (!entry.startsWith(path.join(root,"node_modules","miniflare") + path.sep)) throw new Error("Miniflare must resolve inside installed Wrangler");
  console.log(entry);
' "$wrangler_root")
wrangler_local() {
  action=$1
  shift
  "$node" "$wrangler" d1 "$action" DB --local --config wrangler.toml "$@"
}
# Every D1 CLI call has an explicit --local. Logs stay temporary and off stdout
# on success (the import prints 30,014 statement results in this Wrangler).
stage() {
  label=$1
  shift
  if ! "$@" > "$d/stage.log" 2>&1; then
    printf 'Failed phase: %s\n' "$label" >&2
    tail -c 3000 "$d/stage.log" >&2
    exit 1
  fi
}
cd "$d"
"$node" "$d/local-d1.mjs" "$mf"
cd "$d/source"
stage seed wrangler_local execute --file seed.sql
stage export-source wrangler_local export --output "$d/export-source.sql"
cd "$d/restored"
stage import-restored wrangler_local execute --file "$d/export-source.sql"
stage export-restored wrangler_local export --output "$d/export-restored.sql"
cmp "$d/export-source.sql" "$d/export-restored.sql"
query="SELECT (SELECT count(*) FROM public_urls) AS urls, (SELECT used_count FROM link_usage_limits WHERE link_id='0') AS used_count, (SELECT deleted_at FROM public_urls WHERE id='1') AS removed, (SELECT count(*) FROM link_versions WHERE link_id='1') AS versions, (SELECT count(*) FROM outbox_events) AS events;"
stage restored-state wrangler_local execute --command "$query" --json
"$node" -e '
const fs = require("node:fs");
const assert = require("node:assert/strict");
const [row] = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
assert.equal(row.success, true);
assert.deepEqual(row.results, [{urls:10000,used_count:10,removed:1,versions:2,events:1}]);
console.log(JSON.stringify({ scope:"local Wrangler SQL export/import", exportBytes:fs.statSync(process.argv[2]).size, exportsMatch:true, restored:row.results[0] }));
' "$d/stage.log" "$d/export-source.sql"
SCRIPT
/usr/bin/sandbox-exec -D POC_DIR="$d" -D NODE_ROOT="$node_root" -D WRANGLER_ROOT="$wrangler_root" -D CALLER_HOME="$caller_home" -f "$d/local-only.sb" \
  /usr/bin/env -i PATH="$node_dir:/usr/bin:/bin" HOME="$d/home" TMPDIR="$d/tmp" XDG_STATE_HOME="$d/cache" XDG_CONFIG_HOME="$d/cache" XDG_CACHE_HOME="$d/cache" \
    WRANGLER_SEND_METRICS=false CLOUDFLARE_CF_FETCH_ENABLED=false CI=true \
  /bin/sh "$d/restore.sh" "$d" "$node_bin" "$wrangler_js" "$wrangler_root"

