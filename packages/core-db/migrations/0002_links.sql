CREATE TABLE links (
 id TEXT PRIMARY KEY NOT NULL, destination_url TEXT NOT NULL, title TEXT NOT NULL,
 description TEXT, status TEXT NOT NULL CHECK(status IN ('active','paused','deleted')),
 redirect_status INTEGER NOT NULL CHECK(redirect_status IN (301,302,307,308)),
 is_favorite INTEGER NOT NULL CHECK(is_favorite IN (0,1)),
 starts_at INTEGER, expires_at INTEGER, fallback_url TEXT,
 query_policy TEXT NOT NULL CHECK(query_policy IN ('discard','allowlist','merge','overwrite')),
 revision INTEGER NOT NULL CHECK(revision >= 1),
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER,
 deleted_from_status TEXT CHECK(deleted_from_status IN ('active','paused')),
 CHECK(starts_at IS NULL OR expires_at IS NULL OR starts_at < expires_at),
 CHECK((status='deleted')=(deleted_at IS NOT NULL)),
 CHECK((status='deleted')=(deleted_from_status IS NOT NULL)));
CREATE INDEX links_state_updated ON links(status,updated_at,id);
CREATE TABLE public_urls (
 id TEXT PRIMARY KEY NOT NULL, link_id TEXT NOT NULL REFERENCES links(id) ON DELETE RESTRICT,
 domain_id TEXT NOT NULL REFERENCES domains(id) ON DELETE RESTRICT,
 normalized_slug TEXT NOT NULL COLLATE BINARY CHECK(length(normalized_slug) BETWEEN 1 AND 64 AND normalized_slug NOT GLOB '*[^a-z0-9_-]*' AND substr(normalized_slug,1,1) GLOB '[a-z0-9]'),
 is_primary INTEGER NOT NULL CHECK(is_primary IN (0,1)),
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), created_at INTEGER NOT NULL, deleted_at INTEGER,
 CHECK(deleted_at IS NULL OR enabled=0), UNIQUE(domain_id,normalized_slug));
CREATE UNIQUE INDEX one_primary_per_link ON public_urls(link_id) WHERE is_primary=1;
CREATE TRIGGER keep_url_reservation BEFORE DELETE ON public_urls
 BEGIN SELECT RAISE(ABORT,'public URL reservations are permanent'); END;
CREATE TRIGGER immutable_url_reservation BEFORE UPDATE OF id,domain_id,normalized_slug,link_id ON public_urls
 WHEN NEW.id!=OLD.id OR NEW.domain_id!=OLD.domain_id OR NEW.normalized_slug!=OLD.normalized_slug OR NEW.link_id!=OLD.link_id
 BEGIN SELECT RAISE(ABORT,'public URL reservation identity is immutable'); END;
CREATE TABLE link_versions (
 id TEXT PRIMARY KEY NOT NULL, link_id TEXT NOT NULL REFERENCES links(id) ON DELETE RESTRICT,
 version INTEGER NOT NULL CHECK(version >= 1), snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),
 schema_version INTEGER NOT NULL CHECK(schema_version >= 1),
 change_type TEXT NOT NULL CHECK(change_type IN ('create','edit','delete','restore')),
 change_summary TEXT NOT NULL, actor_id TEXT NOT NULL REFERENCES principals(id) ON DELETE RESTRICT,
 restored_from_version INTEGER, created_at INTEGER NOT NULL, UNIQUE(link_id,version),
 FOREIGN KEY(link_id,restored_from_version) REFERENCES link_versions(link_id,version) ON DELETE RESTRICT);
