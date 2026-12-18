set -euo pipefail
[[ $EUID == 0 ]] || { echo 'Run only from the trusted server-side installation.' >&2; exit 1; }
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin
scripts=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
plugin=/opt/weixin-reminders
state=/home/openclaw/.openclaw
private=/etc/openclaw/we-assistant
backups=/var/backups/we-assistant
service=openclaw-gateway.service
exec 9>/run/we-assistant-release.lock
flock -n 9 || { echo 'Another release is running.' >&2; exit 1; }
[[ -d "$plugin" && ! -L "$plugin" ]]
for tool in runuser systemctl journalctl curl timeout python3; do
    command -v "$tool" >/dev/null || { echo "Missing release dependency: $tool" >&2; exit 1; }
done
runuser -u openclaw -- /bin/sh -ec '
    for workspace do
        test -d "$workspace" && test ! -L "$workspace" && test -w "$workspace" && test -x "$workspace" || exit 1
    done
' check-workspaces "$state/workspace-tt" "$state/workspace-partner" || {
    echo 'Cannot access both rule directories as openclaw; refusing to stop the gateway.' >&2
    exit 1
}
install -d -m700 "$backups"
stage=$(mktemp -d /opt/.we-assistant.XXXXXXXX)
cleanup_stage() {
    if [[ -d "$stage/original" && ! -d "$plugin" ]]; then
        echo "Original plugin retained in $stage/original" >&2
        return
    fi
    rm -rf -- "$stage"
}
trap cleanup_stage EXIT

compare_rules() {
    for agent in tt partner; do
        for file in AGENTS.md SOUL.md; do
            if cmp -s "$stage/$agent-$file" "$state/workspace-$agent/$file"; then
                echo "$agent/$file: identical"
            else
                echo "$agent/$file: changed, review before activation"
            fi
        done
    done
}

backup_current() {
    [[ -s "$plugin/settings.local.json" && ! -L "$plugin/settings.local.json" ]]
    [[ -f "$state/weixin-reminders.sqlite" && ! -L "$state/weixin-reminders.sqlite" ]]
    mkdir "$stage/backup"
    cp -a "$plugin" "$stage/backup/plugin"
    for agent in tt partner; do
        [[ ! -L "$state/workspace-$agent" ]]
        for file in AGENTS.md SOUL.md; do
            [[ -s "$state/workspace-$agent/$file" && ! -L "$state/workspace-$agent/$file" ]]
            install -m600 "$state/workspace-$agent/$file" "$stage/backup/$agent-$file"
        done
    done
    timeout 30 python3 -I - "$state/weixin-reminders.sqlite" "$stage/backup/state.sqlite" <<'PY'
import sqlite3, sys, time
with sqlite3.connect('file:' + sys.argv[1] + '?mode=ro', uri=True) as source, sqlite3.connect(sys.argv[2]) as backup:
    busy = source.execute("SELECT 1 FROM reminders WHERE status='sending' OR (status='pending' AND due <= ?) LIMIT 1", (time.time()*1000 + 240000,)).fetchone()
    if busy:
        sys.exit('Reminder active or due within four minutes; retry later.')
    source.backup(backup)
    if backup.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
        sys.exit('Invalid SQLite backup')
PY
    previous=$(mktemp -d "$backups/$(date -u +%Y%m%d-%H%M%S)-XXXXXXXX")
    mv -T "$stage/backup" "$previous"
    echo "Previous version: ${previous##*/}"
}

install_rules() {
    local source=$1 agent file target failed=0
    for agent in tt partner; do
        for file in AGENTS.md SOUL.md; do
            target="$state/workspace-$agent/$file"
            if [[ ! -L "$target" ]] && cmp -s "$source/$agent-$file" "$target"; then continue; fi
            if ! runuser -u openclaw -- /bin/sh -ec '
                temporary=$(mktemp "$1.XXXXXXXX")
                cat > "$temporary"
                mv -T "$temporary" "$1"
            ' install-rule "$target" < "$source/$agent-$file"; then
                echo "Could not install $agent/$file" >&2
                failed=1
            fi
        done
    done
    return "$failed"
}

restore_previous() {
    trap - ERR INT TERM HUP
    echo 'Release failed; restoring the previous code and rules.' >&2
    systemctl stop "$service"
    if [[ -d "$stage/original" ]]; then
        if [[ -d "$plugin" ]]; then mv "$plugin" "$stage/failed"; fi
        mv "$stage/original" "$plugin"
    fi
    install_rules "$previous" || echo 'Rule restoration incomplete; restarting the previous plugin for recovery.' >&2
    systemctl start "$service"
    bash "$scripts/health-check.sh"
    exit 1
}

activate() {
    install -m640 -g openclaw "$plugin/settings.local.json" "$stage/plugin/settings.local.json"
    backup_current
    set -E
    trap restore_previous ERR INT TERM HUP
    systemctl stop "$service"
    mv "$plugin" "$stage/original"
    mv "$stage/plugin" "$plugin"
    install_rules "$stage"
    systemctl start "$service"
    bash "$scripts/health-check.sh"
    trap - ERR INT TERM HUP
}
