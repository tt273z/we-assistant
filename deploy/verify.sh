#!/bin/bash
set -euo pipefail
umask 077
archive=${1:?Expected V3 archive}
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
expected=$(LC_ALL=C sort deploy/files.txt)
actual=$(tar -tzf "$archive" | sed -e 's|^\./||' -e '/^$/d' -e '/\/$/d' | LC_ALL=C sort)
[[ "$actual" == "$expected" ]]
tar -xzf "$archive" -C "$scratch"
[[ -z "$(find "$scratch" ! -type f ! -type d -print)" ]]
mkdir "$scratch/tests" "$scratch/state"
cp tests/fixtures.mjs tests/v3-integration.test.mjs "$scratch/tests/"
cd "$scratch"
cp config.example.json state/settings.local.json
chmod 600 state/settings.local.json
printf '%s\n' '{"agents":["tt","partner"],"baseUrl":"https://relay.example.org/v1"}' > state/v3.local.json
for agent in tt partner; do
    printf '{"accountId":"account-%s","peer":"peer-%s","token":"test-%s"}\n' "$agent" "$agent" "$agent" > "state/$agent.local.json"
done
WE_V3_DIR="$scratch/state" WE_RELAY_KEY=mock node v3/main.mjs check
node --test tests/v3-integration.test.mjs
