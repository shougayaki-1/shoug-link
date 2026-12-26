CREATE TABLE domains (
 id TEXT PRIMARY KEY NOT NULL, hostname TEXT NOT NULL UNIQUE CHECK(hostname=lower(hostname)),
 status TEXT NOT NULL CHECK(status IN ('pending','active','disabled')),
 is_default INTEGER NOT NULL CHECK(is_default IN (0,1)),
 verified_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 CHECK(status <> 'active' OR verified_at IS NOT NULL));
CREATE UNIQUE INDEX one_default_domain ON domains(is_default) WHERE is_default=1;
CREATE TABLE principals (
 id TEXT PRIMARY KEY NOT NULL, type TEXT NOT NULL CHECK(type IN ('owner','service','api_token','system')),
 external_issuer TEXT, external_subject TEXT, display_name TEXT NOT NULL,
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), created_at INTEGER NOT NULL, last_seen_at INTEGER,
 CHECK((external_issuer IS NULL)=(external_subject IS NULL)),
 UNIQUE(external_issuer,external_subject,type));
