from contextlib import closing
import hashlib
import io
import json
from pathlib import Path
import sqlite3
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import release


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.live = self.root / 'live'
        self.state = self.root / 'state'
        self.archive = self.root / 'candidate.tar.gz'
        self.backups = self.root / 'backups'
        self.state.mkdir()
        (self.live / 'src').mkdir(parents=True)
        (self.live / 'src/main.mjs').write_text('previous')
        (self.live / release.MARKER).write_text('a' * 64)
        for file in ['sessions.sqlite', 'weixin-reminders.sqlite']:
            with closing(sqlite3.connect(self.state / file)) as database:
                database.execute('CREATE TABLE reminders (status TEXT, due INTEGER)')
        self.db = self.state / 'weixin-reminders.sqlite'
        paths = patch.multiple(release, LIVE=self.live, STATE=self.state, ARCHIVE=self.archive, BACKUPS=self.backups)
        paths.start()
        self.addCleanup(paths.stop)

    def package(self, extra=None, skip=None):
        with tarfile.open(self.archive, 'w:gz') as bundle:
            for name in release.MANIFEST.read_text().splitlines():
                if name != skip:
                    bundle.add(ROOT / name, arcname='./' + name)
            if extra:
                bundle.addfile(extra, io.BytesIO(b'X'))
        return hashlib.sha256(self.archive.read_bytes()).hexdigest()

    def test_validate_only(self):
        release.release('--validate', self.package())
        self.assertEqual((self.live / 'src/main.mjs').read_text(), 'previous')
        self.assertFalse(self.backups.exists())

    def test_reject_invalid_before_stop(self):
        with patch.object(release, 'stop') as stop:
            for name in ['../escape', 'openclaw.plugin.json', 'settings.local.json', 'src/main.mjs']:
                extra = tarfile.TarInfo(name)
                extra.size = 1
                with self.assertRaises(RuntimeError):
                    release.release('--activate', self.package(extra))
            with self.assertRaises(RuntimeError):
                release.release('--activate', self.package(skip='src/service.mjs'))
            with self.assertRaises(RuntimeError):
                release.release('--activate', '0' * 64)
            with self.assertRaises(RuntimeError):
                release.release('--restore', '../latest')
            stop.assert_not_called()

    def test_reminder_blocks_switch(self):
        with closing(sqlite3.connect(self.db)) as database:
            database.execute("INSERT INTO reminders VALUES ('pending', 1)")
            database.commit()
        with patch.object(release, 'stop') as stop, self.assertRaisesRegex(RuntimeError, 'Reminder active'):
            release.release('--activate', self.package())
        stop.assert_not_called()

    def swap(self, candidate):
        temporary = self.root / 'swap'
        candidate.rename(temporary)
        self.live.rename(candidate)
        temporary.rename(self.live)

    def test_rollback_on_failed_start_preserves_new_data(self):
        def start():
            if (self.live / release.MARKER).read_text() != 'a' * 64:
                with closing(sqlite3.connect(self.db)) as database:
                    database.execute("INSERT INTO reminders VALUES ('failed', 123)")
                    database.commit()
                raise RuntimeError('missing account')

        with patch.object(release, 'stop'), patch.object(release, 'start', side_effect=start) as launch, \
                patch.object(release, 'exchange', side_effect=self.swap), patch.object(release.subprocess, 'run'):
            with self.assertRaisesRegex(RuntimeError, 'missing account'):
                release.release('--activate', self.package())
            self.assertEqual(launch.call_count, 2)
        self.assertEqual((self.live / 'src/main.mjs').read_text(), 'previous')
        with closing(sqlite3.connect(self.db)) as database:
            self.assertEqual(database.execute('SELECT count(*) FROM reminders').fetchone(), (1,))

    def test_activate_then_restore(self):
        with patch.object(release, 'stop'), patch.object(release, 'start'), patch.object(release, 'exchange', side_effect=self.swap):
            digest = self.package()
            release.release('--activate', digest)
            self.assertEqual((self.live / release.MARKER).read_text().strip(), digest)
            previous = next(self.backups.iterdir())
            self.assertTrue((previous / 'sessions.sqlite').is_file())
            release.release('--restore', previous.name)
            self.assertEqual((self.live / 'src/main.mjs').read_text(), 'previous')

    def test_healthy_accepts_configured_account_count(self):
        payloads = [{'ready': True, 'running': 1, 'expected': 1}, {'ready': True, 'running': 1, 'expected': 2},
                    {'ready': True, 'running': 0, 'expected': 0}]

        class Response:
            status = 200

            def read(self, _limit):
                return json.dumps(payloads[0]).encode()

        class Client:
            def __init__(self, *_args, **_kwargs):
                pass

            def request(self, *_args):
                pass

            def getresponse(self):
                return Response()

            def close(self):
                pass

        result = type('Result', (), {'returncode': 0})()
        for payload, expected in zip(payloads, [True, False, False]):
            Response.read = lambda self, _limit, data=payload: json.dumps(data).encode()
            with patch.object(release.subprocess, 'run', return_value=result), \
                    patch.object(release.http.client, 'HTTPConnection', Client):
                self.assertIs(release.healthy(), expected)


if __name__ == '__main__':
    unittest.main()
