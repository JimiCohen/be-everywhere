#!/bin/sh
# PostOnce: what a visitor gets while a release goes out (D-165).
#
# About every two seconds it asks for the home page and for one API answer at the
# same time, and gives each 2 seconds. It prints one line per round, and when the
# site answers again it says for how long it did not, to about two seconds. It
# only reads.
#
# Start it in a second terminal before `fly deploy`, stop it with Ctrl-C once the
# release is done:
#   scripts/postonce-deploy-probe.sh                       # the live site
#   scripts/postonce-deploy-probe.sh http://localhost:4200  # another address
#
# How to read a line: 200 is an answer. 000 is no answer within 2 seconds: the
# request is held at Fly's door until the web machine passes its check, or
# nothing listens. 502 or 503 is an error page from the web machine itself.
set -u
BASE=${1:-https://beeverywhere.org}
LIMIT=2

ask() {
  curl -s -o /dev/null -m "$LIMIT" -w '%{http_code}' "$1" 2>/dev/null || true
}

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"; exit 0' INT TERM
page_down=""
api_down=""
echo "Asking $BASE about every two seconds. Ctrl-C to stop."
while :; do
  ask "$BASE/" > "$TMP/page" &
  ask "$BASE/api/auth/can-register" > "$TMP/api" &
  wait
  page=$(cat "$TMP/page")
  api=$(cat "$TMP/api")
  now=$(date +%s)
  echo "$(date -u +%H:%M:%S) UTC  page ${page:-000}  api ${api:-000}"
  if [ "$page" = "200" ]; then
    [ -n "$page_down" ] && echo "    The home page answered again after $(( now - page_down )) seconds"
    page_down=""
  else
    page_down=${page_down:-$now}
  fi
  if [ "$api" = "200" ]; then
    [ -n "$api_down" ] && echo "    The API answered again after $(( now - api_down )) seconds"
    api_down=""
  else
    api_down=${api_down:-$now}
  fi
  sleep 1
done
