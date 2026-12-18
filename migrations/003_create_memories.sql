CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY, space TEXT NOT NULL, owner TEXT NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('private','shared','preference')),
  category TEXT NOT NULL, item_key TEXT NOT NULL, body TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, completed_at INTEGER,
  UNIQUE(space, category, item_key)
);
CREATE INDEX IF NOT EXISTS memory_recent ON memories(space, updated_at DESC);
