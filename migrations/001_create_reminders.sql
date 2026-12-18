CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, agent TEXT NOT NULL, body TEXT NOT NULL,
  due INTEGER NOT NULL, repeat TEXT, status TEXT NOT NULL DEFAULT 'pending', last_error INTEGER
);
CREATE INDEX IF NOT EXISTS reminder_time ON reminders(status, due);
