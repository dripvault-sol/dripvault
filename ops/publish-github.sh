#!/bin/bash
# Publish to GitHub under the organization:
#   <ORG>/<ORG>.github.io  <- site/ (website + metadata.json + logo, served by GitHub Pages)
#   <ORG>/dripvault        <- full source (program, tests, ops scripts; keys are never included)
# Auth: the server's gh login (USE_GH=1), or a classic "repo" token in /root/.dripvault-gh-token.
set -euo pipefail
cd "$(dirname "$0")/.."
ORG=${ORG:-dripvault-sol}
if [ "${USE_GH:-}" = 1 ]; then
  api() { gh api "$@"; }
  REMOTE() { echo "https://github.com/$ORG/$1.git"; }
else
  TOKEN=$(tr -d ' \n\r' < /root/.dripvault-gh-token)
  api() { local m=GET d=""; local path=$1; shift; while [ $# -gt 0 ]; do case $1 in -X) m=$2; shift 2;; --input) d=$(cat "$2"); shift 2;; *) shift;; esac; done
          curl -sf -X $m -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" ${d:+-d "$d"} https://api.github.com/$path; }
  REMOTE() { echo "https://x-access-token:$TOKEN@github.com/$ORG/$1.git"; }
fi
echo "publishing as $(api user --jq .login 2>/dev/null || api user | python3 -c 'import sys,json;print(json.load(sys.stdin)["login"])') to $ORG"
J=$(mktemp)
mkrepo() { # name description homepage
  if ! api repos/$ORG/$1 >/dev/null 2>&1; then
    printf '{"name":"%s","description":"%s","homepage":"%s","has_issues":false,"has_wiki":false,"has_projects":false}' "$1" "$2" "$3" > $J
    api orgs/$ORG/repos -X POST --input $J >/dev/null && echo "created $ORG/$1"
  fi
}
push_dir() { # dir repo
  local T; T=$(mktemp -d); cp -r "$1"/. "$T"/
  ( cd "$T" && git init -q -b main && git config user.name "Dripvault" && git config user.email "noreply@dripvault.invalid" \
    && git add -A && git commit -q -m "Dripvault $(date -u +%Y-%m-%dT%H:%MZ)" && git push -q --force "$(REMOTE $2)" main )
  rm -rf "$T"; echo "pushed $1 -> $ORG/$2"
}
SITE_REPO="$ORG.github.io"
mkrepo "$SITE_REPO" 'Dripvault ($DRPV) website' "https://$ORG.github.io"
touch site/.nojekyll
push_dir site "$SITE_REPO"
printf '{"source":{"branch":"main","path":"/"}}' > $J
api repos/$ORG/$SITE_REPO/pages -X POST --input $J >/dev/null 2>&1 && echo "pages enabled" || echo "pages: already enabled or auto-enabled"
mkrepo dripvault "Dripvault vault program, launch tooling and tests" "https://$ORG.github.io"
SRC=$(mktemp -d); git archive HEAD | tar -x -C "$SRC"; push_dir "$SRC" dripvault; rm -rf "$SRC" $J
echo "site: https://$ORG.github.io (Pages can take 1-2 minutes)"
