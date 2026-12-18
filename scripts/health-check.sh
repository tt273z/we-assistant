#!/bin/bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin
command -v runuser >/dev/null || { echo 'Missing health check dependency: runuser' >&2; exit 1; }
service=openclaw-gateway.service
cd /home/openclaw
ready() {
    local invocation
    systemctl is-active --quiet "$service" || return 1
    curl -fsS --max-time 2 http://127.0.0.1:18789/readyz 2>/dev/null |
        python3 -I -c 'import json,sys; sys.exit(json.load(sys.stdin).get("ready") is not True)' 2>/dev/null || return 1
    invocation=$(systemctl show "$service" -p InvocationID --value) || return 1
    [[ -n "$invocation" ]] || return 1
    journalctl "_SYSTEMD_INVOCATION_ID=$invocation" --no-pager -o cat | grep -F 'weixin-reminders: scheduler ready' >/dev/null || return 1
    timeout 45 runuser -u openclaw -- env HOME=/home/openclaw PATH=/home/openclaw/.local/bin:/usr/local/bin:/usr/bin:/bin openclaw channels status --json 2>/dev/null |
        python3 -I -c 'import json,sys
accounts=json.load(sys.stdin)["channelAccounts"]["openclaw-weixin"]
with open(".openclaw/openclaw.json") as config:
    agents=json.load(config)["cron"]["agents"]
expected={agents[name]["delivery"]["accountId"] for name in ("tt", "partner")}
running={row["accountId"] for row in accounts if row.get("running") and not row.get("lastError") and not row.get("restartPending")}
sys.exit(len(expected)!=2 or not expected.issubset(running))' 2>/dev/null || return 1
    [[ "$invocation" == "$(systemctl show "$service" -p InvocationID --value)" ]]
}

while (( SECONDS < 135 )); do
    if ready; then
        echo 'Gateway, scheduler and both Weixin accounts are ready.'
        exit 0
    fi
    sleep 3
done
echo 'Gateway readiness timeout' >&2
exit 1
