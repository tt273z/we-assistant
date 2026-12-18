set -euo pipefail
[[ $EUID == 0 ]] || { echo 'Run only from the trusted server-side installation.' >&2; exit 1; }
umask 077
export PATH=/usr/local/bin:/usr/bin:/bin
scripts=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
plugin=/opt/weixin-reminders
state=/home/openclaw/.openclaw
private=/etc/openclaw/we-assistant
backups=/var/backups/we-assistant
service=openclaw-gateway.service
exec 9>/run/we-assistant-release.lock
flock -n 9 || { echo 'Another release is running.' >&2; exit 1; }
[[ -d "$plugin" && ! -L "$plugin" ]]
install -d -m700 "$backups"
stage=$(mktemp -d /opt/.we-assistant.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT

backup_current() {
    previous=$(mktemp -d "$backups/$(date -u +%Y%m%d-%H%M%S)-XXXXXXXX")
    cp -a "$plugin" "$previous/plugin"
    for agent in tt partner; do
        for file in AGENTS.md SOUL.md; do
            cp -a "$state/workspace-$agent/$file" "$previous/$agent-$file"
        done
    done
    python3 - "$state/weixin-reminders.sqlite" "$previous/state.sqlite" <<'PY'
import sqlite3, sys, time
with sqlite3.connect('file:' + sys.argv[1] + '?mode=ro', uri=True) as source, sqlite3.connect(sys.argv[2]) as backup:
    busy = source.execute("SELECT 1 FROM reminders WHERE status='sending' OR (status='pending' AND due <= ?) LIMIT 1", (time.time()*1000 + 240000,)).fetchone()
    if busy:
        sys.exit('Reminder active or due within four minutes; retry later.')
    source.backup(backup)
    if backup.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
        sys.exit('Invalid SQLite backup')
PY
    echo "Previous version: ${previous##*/}"
}

install_rules() {
    local source=$1
    for agent in tt partner; do
        for file in AGENTS.md SOUL.md; do
            install -o openclaw -g openclaw -m600 "$source/$agent-$file" "$state/workspace-$agent/$file"
        done
    done
}

restore_previous() {
    trap - ERR INT TERM
    echo 'Release failed; restoring the previous code and rules.' >&2
    systemctl stop "$service"
    if [[ -d "$stage/original" ]]; then
        if [[ -d "$plugin" ]]; then mv "$plugin" "$stage/failed"; fi
        mv "$stage/original" "$plugin"
    fi
    install_rules "$previous"
    systemctl start "$service"
    bash "$scripts/health-check.sh"
    exit 1
}

activate() {
    install -m640 -g openclaw "$plugin/settings.local.json" "$stage/plugin/settings.local.json"
    backup_current
    set -E
    trap restore_previous ERR INT TERM
    systemctl stop "$service"
    mv "$plugin" "$stage/original"
    mv "$stage/plugin" "$plugin"
    install_rules "$stage"
    systemctl start "$service"
    bash "$scripts/health-check.sh"
    trap - ERR INT TERM
}
