import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fixture } from './fixtures.mjs';
import { openStore } from '../src/core/database.mjs';

for (const version of ['empty', 'legacy', 'v2']) {
  test(`migrate ${version} twice without dropping data`, test => {
    const { path } = fixture(test);
    const database = new DatabaseSync(path);
    const sql = name => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8');
    if (version !== 'empty') {
      database.exec(sql('001_create_reminders'));
      database.exec("INSERT INTO reminders(id, owner, agent, body, due) VALUES ('id','owner','tt','old',100)");
    }
    if (version === 'v2') {
      database.exec(sql('002_add_reminder_sender'));
      database.exec("UPDATE reminders SET sender='partner'");
      database.exec(sql('003_create_memories'));
      database.exec("INSERT INTO memories VALUES ('id','space','owner','private','cat','key','existing',1,1,NULL)");
    }
    database.close();
    for (let pass = 0; pass < 2; pass++) {
      const store = openStore(path);
      assert.equal(store.prepare('SELECT count(*) AS total FROM we_assistant_migrations').get().total, 3);
      const row = store.prepare('SELECT sender, body FROM reminders').get();
      if (version !== 'empty') assert.equal(row.body, 'old');
      if (version === 'v2') {
        assert.equal(row.sender, 'partner');
        assert.equal(store.prepare('SELECT body FROM memories').get().body, 'existing');
      }
      store.close();
    }
  });
}
