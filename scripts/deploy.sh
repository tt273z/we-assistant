#!/bin/bash
set -euo pipefail
mode=${1:?Expected --validate, --prepare or --activate}
digest=${2:?Expected SHA-256 from the approved build}
[[ $# == 2 && ( "$mode" == --validate || "$mode" == --prepare || "$mode" == --activate ) && "$digest" =~ ^[0-9a-f]{64}$ ]]
source "$(dirname "$0")/release-lib.sh"
python3 -I - "$stage" "$scripts/../deploy/files.txt" "$digest" <<'PY'
import gzip, hashlib, io, os, pathlib, stat, sys, tarfile
stage = pathlib.Path(sys.argv[1])
root = stage / 'plugin'
allowed = set(pathlib.Path(sys.argv[2]).read_text().splitlines())
archive = '/var/lib/jenkins-deploy/we-assistant.tar.gz'
with os.fdopen(os.open(archive, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as source:
    if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
        sys.exit('Expected regular candidate file')
    data = source.read(4 * 1024 * 1024 + 1)
if len(data) > 4 * 1024 * 1024 or hashlib.sha256(data).hexdigest() != sys.argv[3]:
    sys.exit('Candidate size or SHA-256 mismatch')
with gzip.GzipFile(fileobj=io.BytesIO(data)) as compressed:
    content = compressed.read(16 * 1024 * 1024 + 1)
if len(content) > 16 * 1024 * 1024:
    sys.exit('Candidate expands beyond limit')
with tarfile.open(fileobj=io.BytesIO(content), mode='r:') as package:
    for member in package:
        if member.isdir():
            continue
        name = member.name.removeprefix('./')
        if (member.type not in (tarfile.REGTYPE, tarfile.AREGTYPE) or member.issparse()
                or name not in allowed or not 0 < member.size <= 2_000_000):
            sys.exit('Unexpected archive entry')
        allowed.remove(name)
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(package.extractfile(member).read())
if allowed:
    sys.exit('Incomplete release')
PY
printf '%s\n' "$digest" > "$stage/plugin/.release-sha256"
chmod -R u=rwX,go=rX "$stage/plugin"
templates="$stage/plugin/prompts"
for agent in tt partner; do
    [[ -s "$private/names-$agent.md" && ! -L "$private/names-$agent.md" ]]
    {
        cat "$templates/reminder.md"
        printf '\n'
        cat "$templates/relay.md" "$templates/search.md"
        printf '\n'
        cat "$templates/memory.md" "$private/names-$agent.md"
    } > "$stage/$agent-AGENTS.md"
    cp "$templates/common.md" "$stage/$agent-SOUL.md"
done
echo "Verified candidate: $digest"
if [[ "$mode" != --activate ]]; then
    compare_rules
    if [[ "$mode" == --prepare ]]; then backup_current; fi
    echo 'Prepared only. No activation.'
    exit 0
fi
activate
echo "Activated and verified: $digest"
