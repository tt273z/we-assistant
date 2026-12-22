import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

const directory = new URL('../../migrations/', import.meta.url);
const migrations = readdirSync(directory).filter(file => /^\d{3}_.*\.sql$/.test(file)).sort();

function migrate(database) {
  if (!migrations.length) throw new Error('Missing SQL migrations');
  database.exec('BEGIN IMMEDIATE');
  try {
    database.exec('CREATE TABLE IF NOT EXISTS we_assistant_migrations (name TEXT PRIMARY KEY)');
    const applied = history(database);
    for (const file of migrations.slice(applied.length)) {
      const hasSender = file === '002_add_reminder_sender.sql' &&
        database.prepare('PRAGMA table_info(reminders)').all().some(column => column.name === 'sender');
      if (!hasSender) database.exec(readFileSync(new URL(file, directory), 'utf8'));
      database.prepare('INSERT INTO we_assistant_migrations(name) VALUES (?)').run(file);
    }
    database.exec('COMMIT');
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
}

function history(database) {
  const applied = database.prepare('SELECT name FROM we_assistant_migrations ORDER BY name').all();
  if (applied.some((row, index) => row.name !== migrations[index])) throw new Error('Unexpected migration history');
  return applied;
}

export function openStore(path) {
  const database = new DatabaseSync(path);
  try {
    database.exec('PRAGMA busy_timeout=2000');
    const exists = database.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='we_assistant_migrations'").get();
    if (!exists || history(database).length !== migrations.length) migrate(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

export function withStore(store, action) {
  const database = typeof store === 'string' ? openStore(store) : store;
  try {
    return action(database);
  } finally {
    if (database.isTransaction) database.exec('ROLLBACK');
    if (database !== store) database.close();
  }
}
