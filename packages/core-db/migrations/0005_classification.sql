CREATE TABLE folders (
 id TEXT PRIMARY KEY NOT NULL,
 parent_id TEXT REFERENCES folders(id) ON DELETE RESTRICT,
 name TEXT NOT NULL CHECK(length(trim(name))>0),
 normalized_name TEXT NOT NULL CHECK(length(trim(normalized_name))>0),
 sort_order INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 UNIQUE(parent_id,normalized_name));
CREATE UNIQUE INDEX folders_root_name ON folders(normalized_name) WHERE parent_id IS NULL;
CREATE TRIGGER folders_insert_guard BEFORE INSERT ON folders
 WHEN NEW.parent_id IS NOT NULL BEGIN
 SELECT RAISE(ABORT,'invalid folder parent')
 WHERE NEW.parent_id=NEW.id OR NOT EXISTS(SELECT 1 FROM folders WHERE id=NEW.parent_id);
 END;
CREATE TRIGGER folders_update_guard BEFORE UPDATE OF id,parent_id ON folders BEGIN
 SELECT RAISE(ABORT,'immutable folder id') WHERE NEW.id<>OLD.id;
 SELECT RAISE(ABORT,'folder cycle') WHERE EXISTS (
   WITH RECURSIVE ancestors(id) AS (
     SELECT NEW.parent_id UNION
     SELECT f.parent_id FROM folders f JOIN ancestors a ON f.id=a.id
   ) SELECT 1 FROM ancestors WHERE id=NEW.id
 );
 END;
ALTER TABLE links ADD COLUMN folder_id TEXT REFERENCES folders(id) ON DELETE RESTRICT;
CREATE INDEX links_folder_status ON links(folder_id,status);
CREATE TABLE tags (
 id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL CHECK(length(trim(name))>0),
 normalized_name TEXT NOT NULL UNIQUE CHECK(length(trim(normalized_name))>0),
 color TEXT, created_at INTEGER NOT NULL);
CREATE TABLE link_tags (
 link_id TEXT NOT NULL REFERENCES links(id) ON DELETE RESTRICT,
 tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE RESTRICT,
 created_at INTEGER NOT NULL, PRIMARY KEY(link_id,tag_id));
CREATE INDEX link_tags_reverse ON link_tags(tag_id,link_id);
