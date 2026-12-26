-- Protection exists independently of feature flags. Unknown/unsupported
-- records must remain protected. Never include this material in history.
CREATE TABLE link_credentials (
  link_id TEXT NOT NULL PRIMARY KEY REFERENCES links(id) ON DELETE RESTRICT,
  credential_revision INTEGER NOT NULL CHECK(typeof(credential_revision)='integer' AND credential_revision>=1),
  hash_version INTEGER NOT NULL CHECK(hash_version=1),
  salt TEXT NOT NULL CHECK(length(salt)=32 AND salt NOT GLOB '*[^a-f0-9]*'),
  password_hash TEXT NOT NULL CHECK(length(password_hash)=64 AND password_hash NOT GLOB '*[^a-f0-9]*'),
  updated_at INTEGER NOT NULL CHECK(typeof(updated_at)='integer' AND updated_at>=0),
  attempts_json TEXT NOT NULL DEFAULT '[]' CHECK(
    json_valid(attempts_json) AND json_type(attempts_json)='array' AND json_array_length(attempts_json)<=25
  )
);
CREATE TRIGGER advance_credential_revision BEFORE UPDATE OF salt,password_hash,hash_version,credential_revision ON link_credentials
  WHEN NEW.credential_revision<=OLD.credential_revision
  BEGIN SELECT RAISE(ABORT,'credential revision must advance'); END;
