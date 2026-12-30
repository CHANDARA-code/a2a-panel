#!/bin/sh
exec "${A2A_TEST_NODE:-node}" "$(dirname "$0")/fake-cloudflared.js" "$@"
