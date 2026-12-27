#!/usr/bin/env bash
# Release the latest commit of main to the VPS.
# Usage: ops/deploy.sh [--check] [--with-migrations]
#   --check             show what would be released, and change nothing
#   --with-migrations   accept a release that changes the database
# Set the SSH target once on each computer: git config nutrition.deployTarget USER@HOST
set -euo pipefail

check=false
migrations_ok=false
for option in "$@"; do
  case $option in
    --check) check=true ;;
    --with-migrations) migrations_ok=true ;;
    *) echo "Unknown option: $option" >&2; exit 2 ;;
  esac
done
stop() { echo "Stopped: $*" >&2; exit 1; }

cd "$(git rev-parse --show-toplevel)"
target=$(git config nutrition.deployTarget) || stop "set the SSH target with: git config nutrition.deployTarget USER@HOST"
release=${NUTRITION_RELEASE_SCRIPT:-$HOME/Documents/workspace/vps-plugin/plugins/vps/skills/app-release/scripts/release.sh}
[ -x "$release" ] || stop "release.sh is missing. Set NUTRITION_RELEASE_SCRIPT to its path."

git fetch --quiet origin main
commit=$(git rev-parse origin/main)
status=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$target" bin/vps-app status nutrition)
echo "$status"
current=$(awk '$1 == "current" { print $2 }' <<<"$status")
[[ $current =~ ^[0-9a-f]{40}$ ]] || stop "cannot read the live release."
[ "$(grep -cE ' running +healthy ' <<<"$status")" = 3 ] || stop "the live application does not have three healthy containers."
if grep -qi drift <<<"$status"; then stop "the VPS reports drift."; fi
if [ "$current" = "$commit" ]; then echo "The website already runs the latest version."; exit 0; fi
git merge-base --is-ancestor "$current" "$commit" || stop "the live release is not an ancestor of main."

echo
echo "Changes to release:"
git log --first-parent --format='  %h %s%n     %b' "$current..$commit" | sed '/^ *$/d'

result=$(gh run list --workflow checks.yml --branch main --commit "$commit" --limit 1 --json status,conclusion --jq '.[0] | .conclusion // ""')
[ "$result" = success ] || stop "the checks of ${commit:0:7} on main have not passed (${result:-pending or missing})."
changed=$(git diff --name-only "$current" "$commit" -- backend/src/main/resources/db/migration)
if [ -n "$changed" ]; then
  printf 'This release changes the database:\n%s\n' "$changed"
  $check || $migrations_ok || stop "read \"Release a migration\" in .agents/doc/deployment.md, then add --with-migrations."
fi
if $check; then echo "Ready to release ${commit:0:7}. Nothing was changed."; exit 0; fi

# A temporary checkout leaves the current branch and its changes alone.
folder=$(mktemp -d)
trap 'git worktree remove --force "$folder/src" 2>/dev/null || true; rmdir "$folder" 2>/dev/null || true' EXIT
git worktree add --quiet --detach "$folder/src" "$commit"
(cd "$folder/src" && node ops/check-production.mjs && "$release" "$target")

status=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$target" bin/vps-app status nutrition)
echo "$status"
[ "$(awk '$1 == "current" { print $2 }' <<<"$status")" = "$commit" ] || stop "the VPS does not run ${commit:0:7}."
[ "$(grep -cE ' running +healthy ' <<<"$status")" = 3 ] || stop "a container is not healthy."
echo "Released ${commit:0:7}. Reload the website to see it."
