#!/bin/sh
# Starts a worker that serves one tenant, named by a script of package.json. `bootstrap` creates the tenant
# and writes who the workers are, so until then there is nothing to do.
settings=/workers/workers.env

if [ ! -f "$settings" ]; then
  echo "$1 waits for the first tenant. Run bootstrap, as deploy/entry/README.md says."
  trap 'exit 0' TERM INT
  until [ -f "$settings" ]; do sleep 2; done
  trap - TERM INT
fi

set -a
. /identity/settings/oidc.env
. "$settings"
exec node --run "$1"
