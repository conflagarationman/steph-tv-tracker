#!/usr/bin/env bash
# Fails when a change touches a file that only Jonny's Claude should change (list below, reasons in CLAUDE.md,
# "When Steph is the one asking"). Usage: scripts/jonny-only-files.sh <base commit> <new commit>
set -euo pipefail
base=$(git merge-base "$1" "$2")
# --no-renames: moving a file away counts as touching it.
hits=$(git diff --name-only --no-renames "$base" "$2" -- worker family-auth.js shows.json .github \
  scripts/jellyfin-autolog.mjs scripts/install-autolog.sh scripts/systemd scripts/check-new-seasons.mjs tmdb.mjs \
  scripts/jonny-only-files.sh jonny-only-files.test.mjs)
if [ -n "$hits" ]; then
  echo "This change touches files that only Jonny's Claude should change:"
  echo "$hits" | sed 's/^/  - /'
  echo "Take them out of this change, and open an issue that says what's needed."
  exit 1
fi
echo "Only page files. Good to go."
