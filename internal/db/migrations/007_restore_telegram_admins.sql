-- Single administrator with multiple Telegram accounts: the table holds the
-- admin's additional account IDs (same person, same access; the primary ID
-- in Setting receives alerts). Restored after 006 dropped it in error.
CREATE TABLE IF NOT EXISTS TelegramAdmin (
  chat_id INTEGER PRIMARY KEY,
  label VARCHAR NOT NULL DEFAULT '',
  added_at REAL NOT NULL DEFAULT 0
);
