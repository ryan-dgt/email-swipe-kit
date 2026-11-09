#!/usr/bin/env bash
# Pushes every non-empty KEY=value line in ./.env to Cloudflare as a secret on this worker
# (the name comes from wrangler.jsonc). Nothing is echoed. Re-run any time a key rotates.
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env ] || { echo "no .env here: copy .env.example to .env and fill it in"; exit 1; }
name="$(grep -o '"name": *"[^"]*"' wrangler.jsonc | head -1 | sed 's/.*: *"//; s/"$//')"
echo "Setting secrets on $name from ./.env…"
missing=()
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%%$'\r'}"
  [[ -z "$line" || "$line" == \#* || "$line" != *=* ]] && continue
  key="${line%%=*}"; val="${line#*=}"
  val="${val%\"}"; val="${val#\"}"; val="${val%\'}"; val="${val#\'}"
  if [ -z "$val" ]; then missing+=("$key"); continue; fi
  printf '%s' "$val" | npx wrangler secret put "$key" >/dev/null && echo "  ✓ $key"
done < .env
if [ ${#missing[@]} -gt 0 ]; then echo "  ⚠ empty, not set: ${missing[*]}"; fi
echo "Done."
