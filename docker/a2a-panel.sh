#!/bin/sh
if [ "$(id -u)" = 0 ]; then
  exec setpriv --reuid=a2a --regid="$(id -g a2a)" --init-groups node /app/cli.js "$@"
fi
exec node /app/cli.js "$@"
