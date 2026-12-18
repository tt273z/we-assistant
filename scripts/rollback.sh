#!/bin/bash
set -euo pipefail
mode=${1:?Expected --check or --restore}
version=${2:?Expected previous version from the release log}
[[ $# == 2 && ( "$mode" == --check || "$mode" == --restore ) && "$version" =~ ^[0-9]{8}-[0-9]{6}-[A-Za-z0-9]{8}$ ]]
source "$(dirname "$0")/release-lib.sh"
snapshot="$backups/$version"
[[ -s "$snapshot/plugin/index.mjs" && -s "$snapshot/state.sqlite" ]]
cp -a "$snapshot/plugin" "$stage/plugin"
for agent in tt partner; do
    for file in AGENTS.md SOUL.md; do
        [[ -s "$snapshot/$agent-$file" && ! -L "$snapshot/$agent-$file" ]]
        cp "$snapshot/$agent-$file" "$stage/$agent-$file"
    done
done
if [[ "$mode" == --check ]]; then
    compare_rules
    echo 'Rollback files staged. No restoration.'
    exit 0
fi
activate
