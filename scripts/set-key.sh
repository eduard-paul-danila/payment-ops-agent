#!/usr/bin/env bash
# Asks for the OpenAI key without showing it, saves it for Docker Compose and restarts the demo.
set -euo pipefail
cd "$(dirname "$0")/.."
read -rsp 'OpenAI API key (hidden while you paste, then press Enter): ' key
echo
[[ $key == sk-* ]] || { echo 'That does not look like an OpenAI key. Nothing was changed.'; exit 1; }
umask 077
printf 'OPENAI_API_KEY=%s\n' "$key" > .env
chmod 600 .env
docker compose up -d
echo 'Saved. The demo is restarting with the new key.'
