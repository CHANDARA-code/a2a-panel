#!/bin/sh
set -eu

if [ "$(id -u)" != 0 ]; then
  exec "$@"
fi

owner_of() {
  owner="$(stat -c "$1" "${A2A_PROJECTS:-/nonexistent}" 2>/dev/null || echo 0)"
  if [ "$owner" = 0 ]; then echo 1000; else echo "$owner"; fi
}

uid="${A2A_UID:-$(owner_of %u)}"
gid="${A2A_GID:-$(owner_of %g)}"
for id in "$uid" "$gid"; do
  case "$id" in
    '' | *[!0-9]* | 0)
      echo "[a2a-panel] A2A_UID and A2A_GID must be numbers above 0. Agents do not run as root." >&2
      exit 1
      ;;
  esac
done

if [ "$(id -g a2a)" != "$gid" ]; then groupmod -o -g "$gid" a2a; fi
if [ "$(id -u a2a)" != "$uid" ] || [ "$(id -g a2a)" != "$gid" ]; then
  sed -i "s/^a2a:\([^:]*\):[0-9]*:[0-9]*:/a2a:\1:$uid:$gid:/" /etc/passwd
fi

set -- setpriv --reuid="$uid" --regid="$gid" --init-groups "$@"
mounts="$(awk '$5 ~ "^/home/a2a/" { gsub(/\\[0-7][0-7][0-7]/, "?", $5); print $5 }' /proc/self/mountinfo)"
(
  set --
  for mount in $mounts; do set -- "$@" -path "$mount" -prune -o; done
  find /home/a2a "$@" \( ! -user "$uid" -o ! -group "$gid" \) -exec chown -h "$uid:$gid" {} +
)
exec "$@"
