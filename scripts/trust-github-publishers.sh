#!/usr/bin/env bash
# Point the npm trusted publisher (OIDC) of every public package at this
# repository's release workflow. npm keeps one publisher per package and cannot
# edit it, so the one for the old repository is revoked first. Safe to re-run:
# a package that is already right is skipped.
#
# Run it in a terminal, because npm asks for a sign-in and two-factor. At the
# first two-factor page, choose to skip two-factor for 5 minutes.
# Requires npm 11.15.0+.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
repo=amsof/hexok
old_repo=crobinson42/hexok
file=release.yml

if [[ ! -t 0 || ! -t 1 ]]; then
  echo "run this in an interactive terminal: npm asks for two-factor" >&2
  exit 1
fi

npm_ver=$(npm --version)
IFS=. read -r maj min _ <<<"$npm_ver"
if (( maj < 11 || (maj == 11 && min < 15) )); then
  echo "npm $npm_ver is too old for npm trust (need 11.15.0+)" >&2
  exit 1
fi

npm whoami >/dev/null 2>&1 || npm login

# Reads `npm trust list --json`: one JSON object per publisher, or nothing.
# Prints "ok", "none", "revoke <id>", or "other <repository>".
plan='
const [repository, oldRepository, file] = process.argv.slice(1)
const text = require("node:fs").readFileSync(0, "utf8")
const found = (text.match(/^\{[\s\S]*?^\}/gm) ?? []).map((s) => JSON.parse(s))
const right = (p) =>
  p.type === "github" && p.repository === repository && p.file === file &&
  !p.environment && p.permissions?.includes("createPackage")
const [first] = found
if (found.some(right)) console.log("ok")
else if (!first) console.log("none")
else if (first.repository === oldRepository || first.repository === repository) console.log("revoke " + first.id)
else console.log("other " + (first.repository ?? first.type))
'

# npm only offers two-factor when its output is a terminal, so a captured call
# that is refused is repeated once in the open.
list_trust() {
  npm trust list "$1" --json 2>/dev/null && return
  npm trust list "$1" >/dev/tty
  npm trust list "$1" --json
}

count=0
for pkg_json in "$root"/packages/*/package.json; do
  pkg=$(node -p 'const p = require(process.argv[1]); p.private ? "" : p.name' "$pkg_json")
  [[ -n $pkg ]] || continue
  echo "== $pkg"
  current=$(list_trust "$pkg")
  read -r action detail <<<"$(node -e "$plan" "$repo" "$old_repo" "$file" <<<"$current")"
  count=$((count + 1))
  case $action in
    ok)
      echo "already set"
      continue
      ;;
    revoke) npm trust revoke "$pkg" --id "$detail" ;;
    other)
      echo "$pkg trusts $detail, which this script does not expect. Nothing changed for it." >&2
      exit 1
      ;;
  esac
  npm trust github "$pkg" --file "$file" --repo "$repo" --allow-publish -y
done

echo "done: $count packages trust $repo ($file)"
