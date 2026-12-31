-- Enforce one DM conversation per unordered user pair (portable: SQLite + Postgres).
CREATE TABLE IF NOT EXISTS dm_pairs (
  user_low TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_high TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  PRIMARY KEY (user_low, user_high),
  UNIQUE (conversation_id)
);
CREATE INDEX IF NOT EXISTS idx_dm_pairs_conversation_id ON dm_pairs(conversation_id);
