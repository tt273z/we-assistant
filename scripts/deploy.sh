#!/bin/bash
set -euo pipefail
archive=${1:?Expected absolute path to a master tar.gz}
digest=${2:?Expected SHA-256 from the approved build}
[[ "$archive" =~ ^/[^[:cntrl:]]*/we-assistant-master-[0-9a-f]{12}\.tar\.gz$ && "$digest" =~ ^[0-9a-f]{64}$ ]]
source "$(dirname "$0")/release-lib.sh"
install -m600 "$archive" "$stage/release.tar.gz"
printf '%s  %s\n' "$digest" "$stage/release.tar.gz" | sha256sum --check -
python3 - "$stage" "$scripts/../deploy/files.txt" <<'PY'
import pathlib, sys, tarfile
stage = pathlib.Path(sys.argv[1])
root = stage / 'plugin'
allowed = set(pathlib.Path(sys.argv[2]).read_text().splitlines())
with tarfile.open(stage / 'release.tar.gz', 'r:gz') as package:
    for member in package:
        if member.isdir():
            continue
        name = member.name.removeprefix('./')
        if not member.isfile() or name not in allowed or member.size > 2_000_000:
            sys.exit('Unexpected archive entry')
        allowed.remove(name)
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(package.extractfile(member).read())
if allowed:
    sys.exit('Incomplete release')
PY
chmod -R u=rwX,go=rX "$stage/plugin"
for agent in tt partner; do
    cat "$stage/plugin/prompts/"{reminder,relay,search,memory}.md "$private/names-$agent.md" > "$stage/$agent-AGENTS.md"
    cp "$stage/plugin/prompts/common.md" "$stage/$agent-SOUL.md"
done
activate
