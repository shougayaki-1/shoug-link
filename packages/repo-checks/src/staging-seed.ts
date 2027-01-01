// Offline only. Independently verify the target, migration journal (0001–0017),
// Access identity and hostname before preparing a seed. Never log bound values.
type VerifiedSeed = {
  ownerId: string;
  domainId: string;
  issuer: string;
  subject: string;
  hostname: string;
  verifiedAt: number;
  createdAt: number;
};

const uuidV7 = /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const accessIssuer = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/;
const syntheticHost = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+test$/;

const otherTables = [
  'links', 'public_urls', 'link_versions', 'audit_logs', 'outbox_events',
  'idempotency_keys', 'folders', 'tags', 'link_tags',
  'link_usage_limits', 'jobs', 'link_metadata', 'redirect_rules', 'link_health',
  'health_checks', 'link_credentials', 'mcp_operation_logs', 'webhooks',
  'webhook_subscriptions', 'webhook_deliveries', 'pending_actions',
];
const seedTables = ['principals', 'principal_permissions', 'domains'];
const allowedTables = [...seedTables, ...otherTables, 'd1_migrations', 'sqlite_sequence'];
// An explicit journal independent of the files on disk prevents missing
// migration files from silently narrowing the accepted schema.
const requiredMigrations = [
  // The earlier staging record covers only these five migrations.
  '0001_identity.sql',
  '0002_links.sql',
  '0003_effects.sql',
  '0004_principal_permissions.sql',
  '0005_classification.sql',
  // Link state and background work used by the integrated Workers.
  '0006_live_aliases_per_link.sql',
  '0007_usage_limits.sql',
  '0008_metadata_jobs.sql',
  '0009_redirect_rules.sql',
  '0010_link_health.sql',
  '0011_retained_usage_count.sql',
  '0012_link_credentials.sql',
  // Integration tables must exist and be empty even with both features off.
  '0013_mcp_operation_logs.sql',
  '0014_webhooks.sql',
  // Query indexes also have to be present in the journal.
  '0015_metadata_releases.sql',
  '0016_link_list_order.sql',
  '0017_mcp_pending_actions.sql',
];
// Miniflare adds this internal table to an otherwise empty D1 database.
// Pin the exact local DDL, including token boundaries. Unknown formats fail closed.
// Never read or modify the platform table's contents.
const localMetadata = `name='_cf_METADATA' AND coalesce(sql,'')='CREATE TABLE _cf_METADATA (
        key INTEGER PRIMARY KEY,
        value BLOB
      )'`;
const hostedMetadata = `name='_cf_KV' AND coalesce(sql,'')='CREATE TABLE _cf_KV (
        key TEXT PRIMARY KEY,
        value BLOB
      ) WITHOUT ROWID'`;
const untouched = [
  `(SELECT json_group_array(name) FROM (SELECT name FROM d1_migrations ORDER BY id))
    = json_array(${requiredMigrations.map(name => `'${name}'`).join(',')})`,
  `NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type<>'table'
    AND tbl_name IN ('_cf_METADATA','_cf_KV') AND name NOT GLOB 'sqlite_*')`,
  `NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table'
    AND NOT (${localMetadata}) AND NOT (${hostedMetadata})
    AND name NOT IN (${allowedTables.map(name => `'${name}'`).join(',')}))`,
  ...otherTables.map(name => `NOT EXISTS (SELECT 1 FROM ${name})`),
].join(' AND ');
const empty = [untouched, ...seedTables.map(name => `NOT EXISTS (SELECT 1 FROM ${name})`)].join(' AND ');

// The sentinel violates 0001's NOT NULL constraint only on failure. A zero-row
// statement alone would let a D1 batch continue and commit partial grants.
function requireState(condition: string) {
  return `INSERT INTO principals (id) SELECT NULL WHERE (${condition}) IS NOT 1`;
}

const matches = `${untouched}
  AND (SELECT count(*) FROM principals)=1
  AND EXISTS (SELECT 1 FROM principals WHERE id=? AND type='owner' AND enabled=1
    AND external_issuer=? AND external_subject=? AND display_name='Staging owner'
    AND created_at=? AND last_seen_at IS NULL)
  AND (SELECT count(*) FROM principal_permissions)=3
  AND (SELECT count(*) FROM principal_permissions WHERE principal_id=? AND created_at=?
    AND permission IN ('links:create','links:read','links:update'))=3
  AND (SELECT count(*) FROM domains)=1
  AND EXISTS (SELECT 1 FROM domains WHERE id=? AND hostname=? AND status='active'
    AND is_default=1 AND verified_at=? AND created_at=? AND updated_at=?)`;

// Supply a prepare-and-bind callback only. The caller must submit the entire
// batch atomically, then run verify separately. No DB handle or credentials here.
export function prepareStagingSeed<T>(
  input: VerifiedSeed,
  bind: (sql: string, ...params: (string | number)[]) => T,
) {
  const {ownerId, domainId, issuer, subject, hostname, verifiedAt, createdAt} = input;
  if (![ownerId, domainId, issuer, subject, hostname].every(value => typeof value === 'string') ||
      !uuidV7.test(ownerId) || !uuidV7.test(domainId) || ownerId === domainId ||
      !accessIssuer.test(issuer) || !/^[\w-]{1,128}$/.test(subject) ||
      hostname.length > 253 || (hostname !== 's-dev.shoug.org' && !syntheticHost.test(hostname)) ||
      !Number.isSafeInteger(verifiedAt) || !Number.isSafeInteger(createdAt) ||
      verifiedAt <= 0 || verifiedAt > createdAt) {
    throw Error('Invalid Staging seed');
  }

  const identity = [ownerId, issuer, subject, createdAt] as const;
  const domain = [domainId, hostname, verifiedAt, createdAt, createdAt] as const;
  const expected = [...identity, ownerId, createdAt, ...domain];
  return {
    batch: [
      bind(requireState(empty)),
      bind(`INSERT INTO principals (id,type,external_issuer,external_subject,display_name,enabled,created_at)
        VALUES (?,'owner',?,?,'Staging owner',1,?)`, ...identity),
      bind(`INSERT INTO principal_permissions (principal_id,permission,created_at)
        VALUES (?,'links:create',?),(?,'links:read',?),(?,'links:update',?)`,
        ownerId, createdAt, ownerId, createdAt, ownerId, createdAt),
      bind(`INSERT INTO domains (id,hostname,status,is_default,verified_at,created_at,updated_at)
        VALUES (?,?,'active',1,?,?,?)`, ...domain),
      bind(requireState(matches), ...expected),
    ],
    verify: bind(`SELECT (${matches}) AS verified`, ...expected),
  };
}
