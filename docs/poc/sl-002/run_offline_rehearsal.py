"""Offline recording checker, not a server, OAuth client, or network scanner."""
from pathlib import Path
from urllib.parse import urlsplit
import json
import sys
import time

def deny_side_effects(event, args):
    if event.startswith(("socket.", "subprocess.")) or event in {
        "os.system", "os.exec", "os.posix_spawn", "os.spawn", "os.fork"
    }:
        raise RuntimeError("No sockets or subprocesses are permitted")

sys.addaudithook(deny_side_effects)
start = time.perf_counter_ns()
checks = []

def eq(name, actual, expected):
    if actual != expected:
        raise SystemExit("FAIL " + name)
    checks.append(name)

# Exercise the hook on a synthetic event, without opening a socket.
try:
    sys.audit("socket.__new__")
except RuntimeError as exc:
    eq("audit denies synthetic socket event", str(exc),
       "No sockets or subprocesses are permitted")
else:
    raise SystemExit("FAIL audit hook")

x = json.loads(Path(__file__).with_name("manifest.json").read_text(encoding="utf-8"))
e = x["endpoint"]
ep = urlsplit(e)
meta = x["metadata_fixture"]
issuer = x["issuer_fixture"]
cases = x["normal_cases"]
eq("offline manifest", (x["mode"], x["environment"], x["allowed_network_calls"]),
   ("offline-normal-flow-recording", "synthetic-staging", 0))
eq("canonical staging endpoint",
   (ep.scheme, ep.hostname, ep.port, ep.path, ep.username, ep.password, ep.query, ep.fragment),
   ("https", "mcp-dev.link.home.test", None, "/mcp", None, None, "", ""))
eq("same naming shape and distinct hosts",
   tuple(urlsplit(x[key]).hostname for key in (
       "expected_production_shape", "expected_management_shape", "endpoint")),
   ("mcp.link.home.test", "link.home.test", "mcp-dev.link.home.test"))
for key in ("endpoint", "expected_production_shape", "expected_management_shape",
            "metadata_fixture", "issuer_fixture", "callback_fixture"):
    eq("reserved .test " + key, urlsplit(x[key]).hostname.endswith(".test"), True)
eq("path-aware discovery URI", meta, "https://" + ep.netloc + "/.well-known/oauth-protected-resource" + ep.path)
eq("ordered positive flow", [r["event"] for r in cases], [
   "challenge", "resource-metadata", "issuer-metadata", "authorization-request",
   "token-exchange-record", "worker-identity-result", "rpc-list", "rpc-read"])
ch, prm, asmd, authorize, exchange, identity, listing, read = cases
eq("401 advertisement", (ch["url"], ch["status"], ch["scheme"], ch["resource_metadata"]), (e, 401, "Bearer", meta))
eq("metadata fetch and exact advertised resource", (prm["url"], prm["status"], prm["media_type"],
   prm["document"]["resource"], prm["document"]["authorization_servers"], prm["document"]["bearer_methods_supported"]),
   (meta, 200, "application/json", e, [issuer], ["header"]))
d = asmd["document"]
eq("issuer document", (asmd["url"], asmd["status"], d["issuer"], d["response_types_supported"],
   d["code_challenge_methods_supported"]),
   (issuer + "/.well-known/oauth-authorization-server", 200, issuer, ["code"], ["S256"]))
eq("authorization request metadata pairing", (authorize["endpoint"], authorize["response_type"],
   authorize["redirect_uri"], authorize["pkce"]), (d["authorization_endpoint"], "code", x["callback_fixture"], "S256"))
eq("same resource at authorization, exchange and discovery",
   (authorize["resource"], exchange["resource"], prm["document"]["resource"]), (e, e, e))
eq("normal exchange result marker",
   (exchange["endpoint"], exchange["grant_type"], exchange["status"], exchange["result_marker"]),
   (d["token_endpoint"], "authorization_code", 200, "opaque-credential-was-issued-by-mock"))
eq("separate Worker audience fixture result",
   (identity["status"], identity["audience_label"], identity["audience_label"] != e),
   ("mock-platform-assertion-verified", x["expected_protected_audience_label"], True))
eq("JSON POST request fixture", x["request_fixture"],
   {"method":"POST", "media_type":"application/json", "response_media_type":"application/json"})
version = x["expected_protocol_revision"]
for row, idx, method in ((listing, 1, "tools/list"), (read, 2, "tools/call")):
    rq = row["request"]
    eq("RPC " + method + " route/status", (row["url"], row["status"]), (e, 200))
    eq("RPC " + method + " header/body agreement",
       (rq["jsonrpc"], rq["id"], rq["method"], rq["headers"]["Mcp-Method"],
        rq["headers"]["MCP-Protocol-Version"], rq["params"]["_meta"]["io.modelcontextprotocol/protocolVersion"]),
       ("2.0", idx, method, method, version, version))
tool = x["expected_tool"]
eq("only listed read-only operation", listing["result"]["tools"],
   [{"name": tool, "annotations": {"readOnlyHint": True}}])
eq("bounded normal read", (read["request"]["params"]["name"], read["request"]["params"]["arguments"],
   read["request"]["headers"]["Mcp-Name"], read["result"]["structuredContent"]),
   (tool, {}, tool, {"mode": "synthetic-rehearsal", "status": "ok"}))
print(json.dumps({"evidence": "local fixture only", "checks_passed": len(checks), "checks": checks,
                  "measured_ms": round((time.perf_counter_ns()-start)/1e6, 3),
                  "network_calls": 0, "real_cloudflare_or_client_auth": "not exercised"},
                 ensure_ascii=False))
