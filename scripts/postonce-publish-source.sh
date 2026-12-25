#!/bin/sh
# PostOnce: put the source code of a release in the public repository (D-179).
# The licence (AGPL, section 13) asks for the code of the version that runs, so
# run it for every release, right before `fly deploy`:
#   scripts/postonce-publish-source.sh          # shows what would be published
#   scripts/postonce-publish-source.sh --push   # publishes it
#
# One commit per release on top of Postiz's own history: the committed files of
# HEAD without our internal notes, never the working folder.
set -eu
REPO=https://github.com/JimiCohen/be-everywhere.git
AUTHOR="Be Everywhere"
EMAIL="103959914+JimiCohen@users.noreply.github.com"
PRIVATE="handoff reports research docs .claude CLAUDE.md SETUP.md .github/workflows/postonce.yml"

cd "$(git rev-parse --show-toplevel)"
[ -z "$(git status --porcelain)" ] || { echo "Commit first: what runs has to be what is published."; exit 1; }

PARENT=$(git ls-remote "$REPO" refs/heads/main | cut -f1)
[ -n "$PARENT" ] || { echo "Cannot read $REPO"; exit 1; }
git fetch -q "$REPO" main

GIT_INDEX_FILE=$(mktemp -u)
export GIT_INDEX_FILE
trap 'rm -f "$GIT_INDEX_FILE"' EXIT
git read-tree HEAD
# shellcheck disable=SC2086
git rm -r -q --cached --ignore-unmatch -- $PRIVATE
git update-index --add --cacheinfo "100644,$(git rev-parse HEAD:README.md),README.postiz.md"
git update-index --add --cacheinfo "100644,$(git rev-parse HEAD:scripts/postonce-public-readme.md),README.md"
TREE=$(git write-tree)

echo "Changed since the last published version:"
git diff --shortstat "$PARENT" "$TREE"
echo "New files, by folder. An internal one belongs in PRIVATE above:"
git diff --name-only --diff-filter=A "$PARENT" "$TREE" | cut -d/ -f1,2 | sort | uniq -c

# Nothing that looks like a real key leaves this computer. The tests hold
# made-up ones, and this file holds the shapes.
if git grep -nIE 'sk-or-v1-[a-f0-9]{64}|sk-ant-[A-Za-z0-9_-]{80,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|gh[pousr]_[A-Za-z0-9]{36}|FlyV1 |fm2_|-----BEGIN [A-Z ]*PRIVATE KEY-----' "$TREE" -- ':!*.test.ts' ':!*.test.tsx' ':!*.test.mts' ':!scripts/postonce-publish-source.sh' | cut -c1-120 | grep .; then
  echo "STOPPED: this looks like a key."
  exit 1
fi

if [ "$TREE" = "$(git rev-parse "$PARENT^{tree}")" ]; then
  echo "Already published."
  exit 0
fi
[ "${1:-}" = "--push" ] || { echo "Nothing was published. Add --push to publish it."; exit 0; }

COMMIT=$(GIT_AUTHOR_NAME="$AUTHOR" GIT_AUTHOR_EMAIL="$EMAIL" GIT_COMMITTER_NAME="$AUTHOR" GIT_COMMITTER_EMAIL="$EMAIL" \
  git commit-tree "$TREE" -p "$PARENT" -m "Be Everywhere, the version of $(date -u +'%Y-%m-%d %H:%M UTC')")
git push -q "$REPO" "$COMMIT:refs/heads/main"
echo "Published: $COMMIT"
