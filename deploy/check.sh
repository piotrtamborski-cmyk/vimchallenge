#!/usr/bin/env bash
# Checks the running release after a restart: functional and security checks, first against the
# services on this host, then through the public address (the tunnel, or the network of a test
# server). Run it as the service user once both services are restarted:
#
#   sudo -u vimchallenge -H bash ~vimchallenge/current/deploy/check.sh [more options for run.ts]
#
# It expects the services to run the release this script is in (~/current), and takes the public
# address from the web unit's PUBLIC_URL. Exits with 1 when a check failed: then roll back
# (deploy/rollback.sh) unless the failure is understood. Results are kept in ~/checks/.
set -euo pipefail

# The release this script belongs to, even when started through the ~/current link.
release=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)
commit=$(git -C "$release" rev-parse --short=12 HEAD)
local_url=${VC_LOCAL_URL:-http://127.0.0.1:3100}
judge_url=${VC_JUDGE_URL:-http://127.0.0.1:3101}

public_url=${VC_PUBLIC_URL:-}
if [ -z "$public_url" ] && command -v systemctl >/dev/null; then
  public_url=$(systemctl show -p Environment vimchallenge-web 2>/dev/null | tr ' ' '\n' | sed -n 's/^PUBLIC_URL=//p' | tail -1)
fi
if [ -z "$public_url" ]; then
  echo "no PUBLIC_URL in the vimchallenge-web unit; set VC_PUBLIC_URL" >&2
  exit 2
fi

out=${VC_CHECKS:-$HOME/checks}
mkdir -p "$out"
stamp=$(date -u +%Y%m%d-%H%M%S)
run() { node --disable-warning=ExperimentalWarning "$release/packages/deploycheck/src/run.ts" "$@"; }

status=0
echo "== $commit on this host ($local_url)"
run --url "$local_url" --public-url "$public_url" --judge-url "$judge_url" --release "$commit" \
  --json "$out/$stamp-local.json" "$@" || status=1

if [ "$public_url" != "$local_url" ]; then
  echo
  echo "== $commit through $public_url"
  run --url "$public_url" --release "$commit" --json "$out/$stamp-public.json" "$@" || status=1
fi

# Keep the results of the last 30 runs.
ls -1t "$out"/*.json 2>/dev/null | tail -n +61 | xargs -r rm -f

echo
if [ "$status" -ne 0 ]; then
  echo "Some checks failed (results in $out/$stamp-*.json). Unless the failure is understood, roll back:" >&2
  echo "  sudo -u vimchallenge -H bash ~vimchallenge/current/deploy/rollback.sh && systemctl restart vimchallenge-judge vimchallenge-web" >&2
  exit 1
fi
echo "Release $commit passed its checks (results in $out/$stamp-*.json)."
