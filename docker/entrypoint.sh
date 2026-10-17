#!/bin/sh
set -eu

: "${LICENSE_DB_PATH:?Set LICENSE_DB_PATH to the Railway Volume database path}"
: "${PRIVATE_KEY_XML:?Set PRIVATE_KEY_XML to the RSA private-key XML}"

mkdir -p "$(dirname "$LICENSE_DB_PATH")"

uvicorn app:app --host 127.0.0.1 --port 8443 &
python_pid=$!

attempt=0
until python -c 'import socket, sys; s = socket.socket(); s.settimeout(0.1); sys.exit(s.connect_ex(("127.0.0.1", 8443)))'; do
  if ! kill -0 "$python_pid" 2>/dev/null; then
    wait "$python_pid" || true
    echo "Python license service exited before becoming ready." >&2
    exit 1
  fi
  if [ "$attempt" -ge 49 ]; then
    kill "$python_pid" 2>/dev/null || true
    wait "$python_pid" 2>/dev/null || true
    echo "Python license service did not become ready within five seconds." >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  sleep 0.1
done

exec node backend/src/server.js
