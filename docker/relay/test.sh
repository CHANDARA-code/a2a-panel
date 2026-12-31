#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

export COMPOSE_PROJECT_NAME="a2a-relay-test-$$"
export A2A_VERSION="${A2A_VERSION:-test}"
export A2A_RELAY_HOST=localhost
free_port() { node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
http_port="$(free_port)"
https_port="$(free_port)"
work="$(mktemp -d)"
passed=0
client=""

cat > "$work/ports.yaml" <<YAML
services:
  relay:
    healthcheck:
      interval: 1s
  https:
    ports: !override
      - "127.0.0.1:$http_port:80"
      - "127.0.0.1:$https_port:443"
YAML
relay() { docker compose -f docker/relay/compose.yaml -f "$work/ports.yaml" "$@"; }

cleanup() {
  status=$?
  if [ -n "$client" ]; then kill "$client" 2>/dev/null || true; fi
  if [ "$status" != 0 ]; then relay logs --no-color --tail 40 || true; cat "$work/client.log" 2>/dev/null || true; fi
  relay down --volumes --timeout 5 >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT

check() {
  if [ "$2" != "$3" ]; then
    echo "FAILED  $1: expected \"$3\", got \"$2\""
    exit 1
  fi
  passed=$((passed + 1))
  echo "ok      $1"
}
base="https://localhost:$https_port"
code() { curl -s -o /dev/null -m 10 --cacert "$work/root.crt" -w '%{http_code}' "$@" || true; }
wait_for() {
  for _ in $(seq 1 100); do
    if grep -q "$1" "$work/client.log" 2>/dev/null; then echo yes; return; fi
    sleep 0.2
  done
  echo no
}
connect() {
  : > "$work/client.log"
  A2A_RELAY_BASE="$base" NODE_EXTRA_CA_CERTS="$work/root.crt" TEST_KEY="$1" node docker/relay/test-client.js > "$work/client.log" 2>&1 &
  client=$!
}

check "a missing key is explained" "$(A2A_RELAY_KEY='' relay config 2>&1 | grep -c 'openssl rand -hex 32')" 1
A2A_RELAY_KEY="$(node -p 'require("crypto").randomBytes(32).toString("hex")')"
export A2A_RELAY_KEY
relay up --detach --no-build --wait --wait-timeout 90 >/dev/null 2>&1
for _ in $(seq 1 50); do
  if relay cp https:/data/caddy/pki/authorities/local/root.crt "$work/root.crt" >/dev/null 2>&1; then break; fi
  sleep 0.2
done

check "without a computer the page says so" "$(curl -s -m 10 --cacert "$work/root.crt" "$base/" | grep -c 'Your computer is not connected')" 1
check "http leads to https" "$(curl -s -o /dev/null -m 10 -w '%{http_code}' "http://localhost:$http_port/")" 308
check "the relay does not run as root" "$(relay exec -T relay id -u)" 65534
check "the relay cannot write into its container" "$(relay exec -T relay sh -c 'touch /app/x 2>/dev/null && echo yes || echo no')" no
check "the relay itself is not open to the outside" "$(docker port "$(relay ps -q relay)" | wc -l | tr -d ' ')" 0

connect "$(printf 'x%.0s' $(seq 1 40))"
check "a wrong key is refused and explained" "$(wait_for 'does not accept the key')" yes
kill "$client" && wait "$client" 2>/dev/null || true
connect "$A2A_RELAY_KEY"
check "a computer with the right key is online" "$(wait_for 'state online')" yes
check "a request reaches the computer" "$(curl -s -m 10 --cacert "$work/root.crt" "$base/hello")" "hello from the computer"
check "50 requests at the same time all arrive" "$(seq 1 50 | xargs -P 50 -I{} curl -s -m 20 --cacert "$work/root.crt" "$base/hello?{}" | grep -o 'hello from the computer' | wc -l | tr -d ' ')" 50

: > "$work/client.log"
relay restart --timeout 5 relay >/dev/null 2>&1
check "after a restart of the relay the computer connects again by itself" "$(wait_for 'state online')" yes
check "and requests arrive again" "$(curl -s -m 10 --cacert "$work/root.crt" "$base/hello")" "hello from the computer"
kill "$client" && wait "$client" 2>/dev/null || true
client=""
for _ in $(seq 1 50); do
  if [ "$(code "$base/")" = 503 ]; then break; fi
  sleep 0.2
done
check "when the computer goes away the page says so" "$(code "$base/")" 503
echo "$passed checks passed"
