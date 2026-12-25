#!/usr/bin/env bash
# Copy platform keys from ~/postonce/.env to the Fly app, without printing any value.
# Only the variable names below are copied; anything else in .env stays local.
# Usage: scripts/postonce-sync-fly-secrets.sh            (all names found in .env)
set -euo pipefail

APP="${FLY_APP:-postonce-app}"
ENV_FILE="$(cd "$(dirname "$0")/.." && pwd)/.env"

NAMES=(
  OPENROUTER_API_KEY
  X_CLIENT_ID X_CLIENT_SECRET X_API_KEY X_API_SECRET X_BEARER_TOKEN
  LINKEDIN_CLIENT_ID LINKEDIN_CLIENT_SECRET
  LINKEDIN_PAGE_CLIENT_ID LINKEDIN_PAGE_CLIENT_SECRET
  MASTODON_URL MASTODON_CLIENT_ID MASTODON_CLIENT_SECRET
  TELEGRAM_TOKEN TELEGRAM_BOT_NAME
  FACEBOOK_APP_ID FACEBOOK_APP_SECRET
  INSTAGRAM_APP_ID INSTAGRAM_APP_SECRET
  THREADS_APP_ID THREADS_APP_SECRET
  TIKTOK_CLIENT_ID TIKTOK_CLIENT_SECRET
  PINTEREST_CLIENT_ID PINTEREST_CLIENT_SECRET
  YOUTUBE_CLIENT_ID YOUTUBE_CLIENT_SECRET
  GOOGLE_GMB_CLIENT_ID GOOGLE_GMB_CLIENT_SECRET
  REDDIT_CLIENT_ID REDDIT_CLIENT_SECRET
  NEYNAR_CLIENT_ID NEYNAR_SECRET_KEY NEYNAR_APP_FID NEYNAR_APP_MNEMONIC NEYNAR_SPONSOR_SIGNERS
  LENS_APP_ADDRESS LENS_API_KEY
)

[ -f "$ENV_FILE" ] || { echo "No .env at $ENV_FILE"; exit 1; }

pattern="^($(IFS='|'; echo "${NAMES[*]}"))="
found=$(grep -E "$pattern" "$ENV_FILE" | cut -d= -f1 | sort -u || true)
[ -n "$found" ] || { echo "None of the platform keys are in .env yet."; exit 0; }

echo "Copying to Fly app $APP (names only):"
echo "$found" | sed 's/^/  /'
grep -E "$pattern" "$ENV_FILE" | fly secrets import -a "$APP" >/dev/null
echo "Done. Fly restarts the machines with the new keys."
