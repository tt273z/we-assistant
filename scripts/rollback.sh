#!/bin/bash
set -euo pipefail
version=${1:?Expected previous version from the release log}
[[ "$version" =~ ^[0-9]{8}-[0-9]{6}-[A-Za-z0-9]{8}$ ]]
source "$(dirname "$0")/release-lib.sh"
snapshot="$backups/$version"
[[ -f "$snapshot/plugin/index.mjs" && -f "$snapshot/state.sqlite" ]]
cp -a "$snapshot/plugin" "$stage/plugin"
for agent in tt partner; do
    for file in AGENTS.md SOUL.md; do
        cp -a "$snapshot/$agent-$file" "$stage/$agent-$file"
    done
done
activate
