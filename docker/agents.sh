#!/bin/sh
set -eu

if [ "$(id -u)" = 0 ]; then
  exec setpriv --reuid=a2a --regid="$(id -g a2a)" --init-groups "$0" "$@"
fi

only_missing=0
if [ "${1:-}" = "--missing" ]; then
  only_missing=1
  shift
fi
if [ $# = 0 ]; then
  set -- $(echo "${A2A_AGENTS:-}" | tr ',' ' ')
fi

mkdir -p "$HOME/.local/bin"
exec 9>"$HOME/.local/.agents.lock"
flock 9

failed=0
for agent in "$@"; do
  case "$agent" in
    claude) package=@anthropic-ai/claude-code ;;
    codex) package=@openai/codex ;;
    agy) package= ;;
    *)
      echo "[a2a-panel] Unknown agent \"$agent\". Use claude, codex or agy." >&2
      failed=1
      continue
      ;;
  esac
  if [ "$only_missing" = 1 ] && [ -x "$HOME/.local/bin/$agent" ]; then continue; fi
  echo "[a2a-panel] Installing $agent ..."
  if [ -n "$package" ]; then
    npm install --global --prefix "$HOME/.local" --no-audit --no-fund --no-update-notifier --loglevel=error "$package@latest" || failed=1
  else
    installer="$(mktemp)"
    curl -fsSL https://antigravity.google/cli/install.sh -o "$installer" && bash "$installer" || failed=1
    rm -f "$installer"
  fi
  if version="$("$HOME/.local/bin/$agent" --version 2>/dev/null | head -n 1)" && [ -n "$version" ]; then
    echo "[a2a-panel] $agent is ready ($version)"
  else
    echo "[a2a-panel] $agent could not be installed. Try again with: docker compose exec a2a-panel a2a-agents $agent" >&2
    failed=1
  fi
done
exit "$failed"
