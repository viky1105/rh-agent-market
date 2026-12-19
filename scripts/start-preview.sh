#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

cd "$ROOT/quant-engine"
python3 -m uvicorn app.main:app --host 127.0.0.1 --port 8000 &
QUANT_PID=$!

for _ in $(seq 1 30); do
  if curl -sf http://127.0.0.1:8000/health >/dev/null; then
    break
  fi
  sleep 0.5
done

cd "$ROOT/frontend"
npm run build

cd "$ROOT/backend"
npm run build
PORT=4000 QUANT_URL=http://127.0.0.1:8000 node dist/index.js &
API_PID=$!

trap 'kill $QUANT_PID $API_PID 2>/dev/null || true' EXIT
wait
