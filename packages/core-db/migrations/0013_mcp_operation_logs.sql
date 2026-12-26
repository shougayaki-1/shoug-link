-- Only server-selected action, verified principal, result and correlation metadata.
CREATE TABLE mcp_operation_logs (
  id TEXT PRIMARY KEY NOT NULL,
  actor_id TEXT NOT NULL REFERENCES principals(id) ON DELETE RESTRICT,
  tool_name TEXT NOT NULL CHECK(length(tool_name) BETWEEN 1 AND 64),
  result TEXT NOT NULL CHECK(result IN ('success','partial','denied','missing','invalid','conflict','unavailable')),
  request_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL CHECK(typeof(created_at)='integer')
);
CREATE INDEX mcp_actor_time ON mcp_operation_logs(actor_id,created_at);
