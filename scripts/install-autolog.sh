#!/usr/bin/env bash
# Installs the Jellyfin auto-log on Linux-beast (run from a checkout of main, after the PR is
# merged and the Worker with AUTOLOG_KEY is deployed). Refuses to enable the timer until both key
# files exist with chmod 600. Never prints key values.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
keys="$HOME/.config/steph-tv-autolog"
for k in jellyfin.key autolog.key; do
  f="$keys/$k"
  [ -s "$f" ] || { echo "Missing $f (Jonny places it, chmod 600)."; exit 2; }
  [ "$(stat -c %a "$f")" = 600 ] || { echo "$f must be chmod 600."; exit 2; }
done
mkdir -p "$HOME/.local/lib/steph-tv-autolog" "$HOME/.config/systemd/user"
install -m 644 "$here/jellyfin-autolog.mjs" "$HOME/.local/lib/steph-tv-autolog/jellyfin-autolog.mjs"
install -m 644 "$here/systemd/steph-tv-autolog.service" "$here/systemd/steph-tv-autolog.timer" "$HOME/.config/systemd/user/"
node "$HOME/.local/lib/steph-tv-autolog/jellyfin-autolog.mjs" --dry-run
systemctl --user daemon-reload
systemctl --user enable --now steph-tv-autolog.timer
systemctl --user list-timers steph-tv-autolog.timer --no-pager
