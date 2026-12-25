-- Explicit route permissions, distinct from authentication. No implicit owner grant.
CREATE TABLE principal_permissions (
 principal_id TEXT NOT NULL REFERENCES principals(id) ON DELETE RESTRICT,
 permission TEXT NOT NULL CHECK(length(permission) BETWEEN 1 AND 64),
 created_at INTEGER NOT NULL,
 PRIMARY KEY(principal_id,permission));
