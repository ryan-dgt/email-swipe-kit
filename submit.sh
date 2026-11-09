#!/usr/bin/env bash
# File one saved .eml without Gmail (testing, or an email someone forwarded you as an attachment).
#   bash submit.sh path/to/email.eml [gmail-id] [received-at ISO or epoch ms]
# The gmail-id is any unique 6-64 char id (default: hash of the file). Reads INGEST_KEY from ./.env.
set -euo pipefail
cd "$(dirname "$0")"
f="$1"; [ -f "$f" ] || { echo "no such file: $f"; exit 1; }
id="${2:-$(shasum "$f" | cut -c1-16)}"
recv="${3:-}"
key="$(grep '^INGEST_KEY=' .env | cut -d= -f2-)"
url="$(grep -o '"PUBLIC_URL": *"[^"]*"' wrangler.jsonc | sed 's/.*: *"//; s/"$//')"
curl -sS -X POST "$url/ingest" \
  -H "Authorization: Bearer $key" -H "Content-Type: message/rfc822" \
  -H "X-Gmail-Id: $id" ${recv:+-H "X-Received-At: $recv"} \
  --data-binary @"$f"
echo
