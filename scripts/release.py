import fcntl
from contextlib import closing
import gzip
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import tarfile
import tempfile
import time


LIVE = Path('/opt/we-assistant-v3')
STATE = Path('/var/lib/we-assistant-v3')
BACKUPS = Path('/var/backups/we-assistant')
ARCHIVE = Path('/var/lib/jenkins-deploy/we-assistant.tar.gz')
MANIFEST = Path(__file__).resolve().parent.parent / 'deploy/files.txt'
SERVICE = 'we-assistant-v3.service'
MARKER = '.release-sha256'
MAX_ARCHIVE = 4 * 1024 * 1024
MAX_CONTENT = 16 * 1024 * 1024


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def unpack(source, digest, target):
    require(re.fullmatch('[a-f0-9]{64}', digest), 'Invalid digest')
    with os.fdopen(os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
        require(stat.S_ISREG(os.fstat(stream.fileno()).st_mode), 'Not a regular archive')
        data = stream.read(MAX_ARCHIVE + 1)
    require(len(data) <= MAX_ARCHIVE and hashlib.sha256(data).hexdigest() == digest, 'Archive digest mismatch')
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as compressed:
        content = compressed.read(MAX_CONTENT + 1)
    require(len(content) <= MAX_CONTENT, 'Oversized content')
    allowed = set(MANIFEST.read_text().splitlines())
    require({'src/main.mjs', 'src/service.mjs', 'package.json'} <= allowed, 'Not a V3 manifest')
    directories = {str(parent) for name in allowed for parent in Path(name).parents}
    target.mkdir()
    with tarfile.open(fileobj=io.BytesIO(content), mode='r:') as archive:
        for entry in archive:
            name = entry.name.removeprefix('./')
            if entry.isdir():
                require(name in directories and entry.size == 0, 'Invalid directory')
                directories.remove(name)
                continue
            require(entry.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not entry.issparse()
                    and name in allowed and 0 < entry.size <= 2_000_000, 'Invalid package entry')
            allowed.remove(name)
            file = target / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(archive.extractfile(entry).read())
    require(not allowed, 'Missing package files')
    package = json.loads((target / 'package.json').read_text())
    require(package['name'] == 'we-assistant' and package['version'].startswith('3.'), 'Not a V3 release')
    (target / MARKER).write_text(digest + '\n')
    for file in [target, *target.rglob('*')]:
        file.chmod(0o755 if file.is_dir() else 0o644)


def healthy():
    if subprocess.run(['systemctl', 'is-active', '--quiet', SERVICE], timeout=5).returncode:
        return False
    client = http.client.HTTPConnection('127.0.0.1', 18790, timeout=3)
    try:
        client.request('GET', '/readyz')
        response = client.getresponse()
        status = json.loads(response.read(65536))
        expected = status.get('expected')
        return (response.status == 200 and status.get('ready') is True
                and isinstance(expected, int) and expected >= 1 and status.get('running') == expected)
    except (OSError, ValueError, http.client.HTTPException):
        return False
    finally:
        client.close()


def start():
    subprocess.run(['systemctl', 'start', SERVICE], check=True, timeout=60)
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        if healthy():
            return
        time.sleep(2)
    raise RuntimeError('V3 readiness timeout')


def stop():
    subprocess.run(['systemctl', 'stop', SERVICE], check=True, timeout=155)
    require(subprocess.check_output(['systemctl', 'show', SERVICE, '-p', 'MainPID', '--value']).strip() == b'0',
            'Old process is still running')


def check_idle():
    file = STATE / 'weixin-reminders.sqlite'
    require(file.is_file() and not file.is_symlink(), 'Missing state database')
    with closing(sqlite3.connect(f'file:{file}?mode=ro', uri=True, timeout=3)) as database:
        active = database.execute("SELECT 1 FROM reminders WHERE status='sending' OR (status='pending' AND due<=?) LIMIT 1",
                                  (time.time() * 1000 + 300_000,)).fetchone()
        require(not active, 'Reminder active or due within five minutes')


def snapshot():
    BACKUPS.mkdir(mode=0o700, exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix=time.strftime('v3-release-%Y%m%dT%H%M%SZ-', time.gmtime()), dir=BACKUPS))
    shutil.copytree(LIVE, folder / 'code')
    for name in ['sessions.sqlite', 'weixin-reminders.sqlite']:
        file = STATE / name
        require(file.is_file() and not file.is_symlink(), 'Missing database')
        with closing(sqlite3.connect(f'file:{file}?mode=ro', uri=True)) as source, closing(sqlite3.connect(folder / name)) as target:
            source.backup(target)
            require(target.execute('PRAGMA quick_check').fetchone() == ('ok',), 'Invalid state backup')
    print('Previous version:', folder.name, flush=True)
    return folder


def exchange(directory):
    subprocess.run(['mv', '--exchange', '--no-copy', '-T', directory, LIVE], check=True)


def activate(candidate):
    require(LIVE.is_dir() and not LIVE.is_symlink(), 'Missing installed service')
    check_idle()
    swapped = False
    try:
        stop()
        check_idle()
        snapshot()
        exchange(candidate)
        swapped = True
        start()
    except Exception:
        if swapped:
            stop()
            exchange(candidate)
        subprocess.run(['systemctl', 'reset-failed', SERVICE], check=False)
        start()
        print('Previous V3 code restarted. Live data retained.', flush=True)
        raise


def release(mode, value):
    require(mode in ('--validate', '--activate', '--restore'), 'Invalid release mode')
    with tempfile.TemporaryDirectory(prefix='.we-assistant-v3-', dir=LIVE.parent) as stage:
        candidate = Path(stage) / 'code'
        if mode == '--restore':
            require(re.fullmatch(r'v3-release-\d{8}T\d{6}Z-[\w-]{8}', value), 'Invalid version')
            source = BACKUPS / value / 'code'
            require((source / 'src/main.mjs').is_file() and (source / MARKER).is_file(), 'Invalid backup')
            shutil.copytree(source, candidate)
        else:
            unpack(ARCHIVE, value, candidate)
        if mode == '--validate':
            print('Validated V3 archive:', value)
            return
        activate(candidate)
        print('V3 active:', (LIVE / MARKER).read_text().strip(), flush=True)


if __name__ == '__main__':
    os.umask(0o077)
    os.environ['PATH'] = '/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin'
    require(os.geteuid() == 0 and len(sys.argv) == 3, 'Use the installed administrator entry point')
    with open('/run/we-assistant-release.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        release(*sys.argv[1:])
