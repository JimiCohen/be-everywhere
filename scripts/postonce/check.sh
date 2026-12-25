#!/usr/bin/env bash
# PostOnce stop hook: typecheck + tests for PostOnce code. Exit 2 blocks the stop.
input="$(cat 2>/dev/null || true)"
# Do not loop: if this stop was already blocked once, report and let it end.
if printf '%s' "$input" | grep -q '"stop_hook_active"[[:space:]]*:[[:space:]]*true'; then
  echo "postonce: checks still failing after a retry; stopping so the owner sees it." >&2; exit 0
fi
root="$(cd "$(dirname "$0")/../.." && pwd)" || { echo "postonce: cannot locate repo" >&2; exit 2; }
cd "$root" || exit 2
has_code=0
for d in libraries/nestjs-libraries/src/postonce apps/frontend/src/components/postonce; do
  [ -d "$d" ] && has_code=1
done
[ "$has_code" = 0 ] && { echo "postonce: no PostOnce code yet, nothing to check" >&2; exit 0; }
for s in postonce:typecheck postonce:test; do
  grep -q "\"$s\"" package.json || { echo "postonce: PostOnce code exists but script '$s' is missing from package.json." >&2; exit 2; }
done
[ -d node_modules ] || { echo "postonce: node_modules missing. Run pnpm install." >&2; exit 2; }
pnpm run -s postonce:typecheck && pnpm run -s postonce:test && exit 0
echo "VERIFICATION FAILED: fix PostOnce typecheck/test errors before finishing." >&2
exit 2
