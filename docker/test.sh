#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

export COMPOSE_PROJECT_NAME="a2a-test-$$"
export A2A_CONTAINER_NAME="$COMPOSE_PROJECT_NAME"
export A2A_VERSION="${A2A_VERSION:-test}"
export A2A_PORT="${A2A_PORT:-$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')}"
export A2A_AGENTS=""
work="$(mktemp -d)"
export A2A_PROJECTS="$work/my projects"
mkdir -p "$A2A_PROJECTS/shop"
base="http://127.0.0.1:$A2A_PORT"
passed=0

cleanup() {
  status=$?
  if [ "$status" != 0 ]; then docker compose logs --no-color --tail 40 || true; fi
  docker compose down --volumes --timeout 5 >/dev/null 2>&1 || true
  rm -rf "$work" 2>/dev/null || sudo rm -rf "$work"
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
code() { curl -s -o /dev/null -m 10 -w '%{http_code}' "$@" || true; }
inside() { docker compose exec -T a2a-panel "$@"; }
up() { docker compose up --detach --no-build --wait --wait-timeout 60 >/dev/null 2>&1; }

if [ "${1:-}" != "--no-build" ]; then docker compose build --quiet; fi
up

check "the panel page opens on this computer" "$(code "$base/dashboard")" 200
check "the panel page also opens as localhost" "$(code "http://localhost:$A2A_PORT/dashboard")" 200
check "a page that pretends to be the panel is refused" "$(code -H 'Host: evil.example' "$base/dashboard")" 403
check "changes without the token are refused" "$(code -X POST -H 'Content-Type: application/json' -d '{}' "$base/api/tasks")" 401
check "the version is right" "$(inside a2a-panel version)" "$(node -p 'require("./package.json").version')"

container_ip="$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$A2A_CONTAINER_NAME")"
check "another container cannot reach the panel" "$(docker run --rm --network "${COMPOSE_PROJECT_NAME}_default" --entrypoint curl "ghcr.io/chandara-code/a2a-panel:$A2A_VERSION" -s -o /dev/null -m 5 -w '%{http_code}' -H "Host: localhost:$A2A_PORT" "http://$container_ip:$A2A_PORT/dashboard" || true)" 000
check "the refused address is in the log" "$(docker compose logs --no-color | grep -c 'Refused a connection from')" 1

owner="$(stat -c %u "$A2A_PROJECTS")"
if [ "$owner" = 0 ]; then owner=1000; fi
check "the server runs as the owner of the project folder" "$(inside sh -c 'ps -o uid= -p "$(pgrep -f "^node /app/docker/start.js")"' | tr -d ' ')" "$owner"
check "agents cannot change the app itself" "$(inside setpriv --reuid=a2a --regid=a2a --init-groups sh -c 'touch /app/src/x 2>/dev/null && echo yes || echo no')" no
check "the app user cannot become root" "$(inside setpriv --reuid=a2a --regid=a2a --init-groups sh -c 'grep -E "^(NoNewPrivs|CapEff)" /proc/self/status | tr -d "\n\t"')" "CapEff:0000000000000000NoNewPrivs:1"

inside setpriv --reuid=a2a --regid=a2a --init-groups sh -c 'mkdir -p ~/.local/bin && cat > ~/.local/bin/claude && chmod +x ~/.local/bin/claude' <<'AGENT'
#!/bin/sh
if [ "$1" = "--version" ]; then echo "0.0.0 (test agent)"; exit 0; fi
prompt="$(cat)"
case "$prompt" in
  *"stay busy"*) sleep 300 & wait ;;
esac
echo "made by the agent" > made.txt
echo '{"type":"result","subtype":"success","is_error":false,"result":"Wrote made.txt","session_id":"docker-test-session","usage":{"input_tokens":3,"output_tokens":4}}'
AGENT
token="$(inside cat /home/a2a/.a2a-panel/token)"
api() { curl -s -m 20 -H "X-A2A-Token: $token" -H 'Content-Type: application/json' "$@"; }
field() { node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const v=process.argv[1].split(".").reduce((o,k)=>o&&o[k],JSON.parse(s));console.log(v===undefined?"":v)})' "$1"; }
task() { node -e 'console.log(JSON.stringify({role:"web-engineer",prompt:process.argv[1],workspace:process.argv[2],account:"claude",mode:"accept-edits"}))' "$1" "$A2A_PROJECTS/shop"; }
wait_for() {
  for _ in $(seq 1 60); do
    current="$(api "$base/api/tasks/$1" | field task.status)"
    if [ "$current" = "$2" ]; then break; fi
    sleep 0.25
  done
  echo "$current"
}
id="$(api -X POST -d "$(task 'write a file')" "$base/api/tasks" | field taskId)"
check "a task runs in the project folder" "$(wait_for "$id" completed)" completed
check "its file is on this computer" "$(cat "$A2A_PROJECTS/shop/made.txt")" "made by the agent"
check "the file belongs to you" "$(stat -c %u "$A2A_PROJECTS/shop/made.txt")" "$owner"
id="$(api -X POST -d "$(task 'stay busy')" "$base/api/tasks" | field taskId)"
check "a longer task starts" "$(wait_for "$id" running)" running
sleep 1
api -X POST "$base/api/tasks/$id/cancel" >/dev/null
check "cancel stops it" "$(wait_for "$id" cancelled)" cancelled
sleep 1
check "nothing of it is left" "$(inside sh -c 'ps -eo stat=,args= | grep -cE "[s]leep 300|^Z"' || true)" 0

inside a2a-panel session new shell probe --folder "$A2A_PROJECTS/shop" >/dev/null
inside a2a-panel session send probe 'echo "terminal $((40 + 2))"' >/dev/null
for _ in $(seq 1 40); do
  screen="$(inside a2a-panel session read probe || true)"
  case "$screen" in *"terminal 42"*) break ;; esac
  sleep 0.25
done
check "a terminal session works" "$(echo "$screen" | grep -c '^ *terminal 42' | sed 's/[1-9][0-9]*/yes/')" yes

mcp='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
check "Claude Code on this computer can connect with docker exec" "$( (echo "$mcp"; sleep 2) | docker exec -i "$A2A_CONTAINER_NAME" a2a-panel mcp | grep -c '"name":"a2a_dispatch_to_antigravity"')" 1

started="$(date +%s)"
docker compose stop --timeout 20 >/dev/null 2>&1
check "it stops quickly" "$([ $(($(date +%s) - started)) -lt 8 ] && echo yes || echo no)" yes
docker compose down >/dev/null 2>&1
up
check "the token stays the same in a new container" "$(inside cat /home/a2a/.a2a-panel/token)" "$token"
check "finished tasks are still there" "$(api "$base/api/tasks/$id" | field task.status)" cancelled

if [ "$(uname)" = Linux ]; then
  docker compose down --volumes >/dev/null 2>&1
  sudo chown -R 4321:4322 "$A2A_PROJECTS"
  up
  check "another owner of the folder is picked up" "$(inside a2a-panel version >/dev/null && inside sh -c 'stat -c %u:%g /home/a2a/.a2a-panel/token')" 4321:4322
  A2A_UID=0 docker compose up --detach --no-build --force-recreate >/dev/null 2>&1
  sleep 2
  check "running agents as root is refused" "$(docker compose logs --no-color | grep -c 'Agents do not run as root' | sed 's/[1-9][0-9]*/yes/')" yes
fi

if [ "${A2A_TEST_AGENTS:-}" ]; then
  docker compose down --volumes >/dev/null 2>&1
  sudo chown -R "$(id -u):$(id -g)" "$A2A_PROJECTS" 2>/dev/null || true
  export A2A_AGENTS="$A2A_TEST_AGENTS"
  up
  for agent in $A2A_TEST_AGENTS; do
    for _ in $(seq 1 180); do
      if docker compose logs --no-color | grep -qE "\] $agent (is ready|could not)"; then break; fi
      sleep 1
    done
    docker compose logs --no-color | grep -E "\] $agent (is ready|could not)" | tail -1
    check "$agent installs itself" "$(docker compose logs --no-color | grep -cE "\] $agent is ready")" 1
  done
fi

echo "$passed checks passed"
