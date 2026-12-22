#!/usr/bin/env bash
# Sends the newest database copy off the host, encrypted with age, and once a day the server's
# configuration that is not in git (secrets, units, tunnel). Run as root by vimchallenge-offsite.timer:
#
#   bash /home/vimchallenge/current/deploy/offsite.sh            # send, verify there, prune there
#   bash /home/vimchallenge/current/deploy/offsite.sh --status   # age of the last good run; 1 when stale
#
# Settings come from the environment (systemd reads /etc/vimchallenge/offsite.env):
#   OFFSITE_TARGET       user@host:directory over ssh, or a local directory (a mounted disk)
#   OFFSITE_SSH_KEY      private key for the ssh target (default /etc/vimchallenge/offsite-key)
#   OFFSITE_SSH_PORT     default 22
#   OFFSITE_RECIPIENTS   age public keys, one per line (default /etc/vimchallenge/offsite-recipients.txt)
#   OFFSITE_KEEP_DAYS    the last copy of each day stays this many days (default 14)
#   OFFSITE_KEEP_MONTHS  and the last copy of each of this many months (default 0)
#   OFFSITE_MAX_AGE_HOURS  a newest local copy older than this fails the run (default 3)
#
# The defaults keep the promise of the site's privacy page: deleted data leaves the copies within two
# weeks. Longer ones need another text there.
#
# The host holds only the public key: what is sent cannot be read there or on the target. The
# private key stays off the servers (deploy/README.md, Off-host copies).
#
# On the target:
#   db/vimchallenge-<UTC time>[-release].db.age   the copy, encrypted
#   db/vimchallenge-<UTC time>[-release].db.sha256  checksum of the copy before encryption
#   config/config-<UTC day>.tar.gz.age             configuration, with MANIFEST.txt inside
# Every copy stays for 48 hours, then the last of each day for the days to keep, and the last of
# each month for the months to keep. Pruning happens only after an upload was verified there.
set -Eeuo pipefail
umask 077
shopt -s nullglob

backups=${VC_BACKUPS:-/var/backups/vimchallenge}
state=${VC_OFFSITE_STATE:-/var/lib/vimchallenge-offsite}
target=${OFFSITE_TARGET:-}
key=${OFFSITE_SSH_KEY:-/etc/vimchallenge/offsite-key}
port=${OFFSITE_SSH_PORT:-22}
recipients=${OFFSITE_RECIPIENTS:-/etc/vimchallenge/offsite-recipients.txt}
keep_days=${OFFSITE_KEEP_DAYS:-14}
keep_months=${OFFSITE_KEEP_MONTHS:-0}
max_age_h=${OFFSITE_MAX_AGE_HOURS:-3}
now=${VC_NOW:-$(date -u +%s)}
# Paths that exist are packed; globs are fine. VC_CONFIG_PATHS (space-separated) replaces the list.
config_paths=(
  /etc/vimchallenge
  /etc/systemd/system/vimchallenge-*
  /etc/systemd/system/cloudflared*
  /etc/cloudflared
  /root/.cloudflared
)
if [ -n "${VC_CONFIG_PATHS:-}" ]; then read -r -a config_paths <<< "$VC_CONFIG_PATHS"; fi

log() { echo "offsite: $*"; }
die() { echo "offsite: FAILED: $*" >&2; exit 1; }
trap 'die "unexpected error near line $LINENO"' ERR

if [ "${1:-}" = --status ]; then
  [ -f "$state/last-success" ] || { echo "offsite: no good run recorded in $state"; exit 1; }
  last=$(cat "$state/last-success")
  age=$(( (now - last) / 60 ))
  echo "offsite: last good run $age minutes ago ($(cat "$state/last-copy" 2>/dev/null || echo '?'))"
  (( age <= max_age_h * 60 )) || { echo "offsite: older than $max_age_h hours"; exit 1; }
  exit 0
fi

[ -n "$target" ] || die "OFFSITE_TARGET is not set (see /etc/vimchallenge/offsite.env)"
[ -r "$recipients" ] || die "no age public keys in $recipients"
command -v age >/dev/null || die "age is not installed (apt install age)"

# The target: a directory here, or one reached over ssh.
case $target in
  /*) local_dir=$target; ssh_cmd=() ;;
  *:*)
    local_dir=
    host=${target%%:*} dir=${target#*:}
    [ -n "$dir" ] || die "OFFSITE_TARGET needs a directory after the colon"
    mkdir -p "$state"
    ssh_cmd=(ssh -i "$key" -p "$port" -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15
             -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$state/known_hosts")
    ;;
  *) die "OFFSITE_TARGET must be an absolute directory or user@host:directory" ;;
esac
# Runs a shell command inside the target directory.
there() {
  if [ -n "$local_dir" ]; then (mkdir -p "$local_dir" && cd "$local_dir" && bash -c "$1")
  else "${ssh_cmd[@]}" "$host" "mkdir -p $(printf %q "$dir") && cd $(printf %q "$dir") && $1"; fi
}
send() { # <local directory> <directory under the target>
  if [ -n "$local_dir" ]; then rsync -rt --chmod=D700,F600 "$1/" "$local_dir/$2/"
  else rsync -rt --partial --timeout=180 --chmod=D700,F600 -e "${ssh_cmd[*]}" "$1/" "$host:$dir/$2/"; fi
}

# 1. The newest local copy: recent and sound, or the hourly backup itself is failing.
copies=("$backups"/vimchallenge-*.db)
(( ${#copies[@]} )) || die "no copies in $backups"
newest=$(printf '%s\n' "${copies[@]}" | sed 's|.*/||' | sort | tail -1)
copy_time() { # vimchallenge-20261129T111700Z[-release].db -> seconds since 1970
  local t=${1#vimchallenge-}; t=${t:0:16}
  date -u -d "${t:0:4}-${t:4:2}-${t:6:2} ${t:9:2}:${t:11:2}:${t:13:2}" +%s
}
copy_age=$(( (now - $(copy_time "$newest")) / 3600 ))
(( copy_age <= max_age_h )) || die "the newest copy $newest is ${copy_age}h old: check vimchallenge-backup"

mkdir -p "$state"
stage=$(mktemp -d "$state/.stage-XXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/db" "$stage/config"
there "mkdir -p db config .incoming && chmod 700 . db config .incoming"

sent=()
if [ "$(cat "$state/last-copy" 2>/dev/null)" != "$newest" ]; then
  # 2. Encrypt. The checksum of the plain copy travels as it is, so a decrypted copy can be checked.
  (cd "$backups" && sha256sum "$newest") > "$stage/db/$newest.sha256"
  age -R "$recipients" -o "$stage/db/$newest.age" "$backups/$newest"
  sent+=("db/$newest.age" "db/$newest.sha256")
fi

day=$(date -u -d "@$now" +%Y%m%d)
if [ "$(cat "$state/last-config" 2>/dev/null)" != "$day" ]; then
  # 3. Configuration, once a day: what exists of the list, and a manifest of where it came from.
  rel=()
  for p in "${config_paths[@]}"; do
    for q in $p; do if [ -e "$q" ]; then rel+=("${q#/}"); fi; done
  done
  {
    echo "host:     $(hostname)"
    echo "taken:    $(date -u -d "@$now" +%Y-%m-%dT%H:%M:%SZ)"
    echo "release:  $(readlink /home/vimchallenge/current 2>/dev/null || echo '?')"
    echo "node:     $(node --version 2>/dev/null || echo '?')"
    echo; echo "== included =="; printf '/%s\n' "${rel[@]}"
    echo; echo "== timers =="; systemctl list-timers --all --no-pager 'vimchallenge-*' 2>/dev/null || true
  } > "$stage/MANIFEST.txt"
  tar -czf - -C / "${rel[@]}" -C "$stage" MANIFEST.txt | age -R "$recipients" -o "$stage/config/config-$day.tar.gz.age"
  rm "$stage/MANIFEST.txt"
  sent+=("config/config-$day.tar.gz.age")
fi

if (( ${#sent[@]} )); then
  # 4. Upload into .incoming, check every file there, and only then move it into place.
  (cd "$stage" && sha256sum "${sent[@]}") > "$stage/SHA256SUMS"
  run=incoming-$(date -u -d "@$now" +%Y%m%dT%H%M%SZ)
  there "rm -rf -- .incoming/$run"
  send "$stage" ".incoming/$run"
  there "cd .incoming/$run && sha256sum -c --quiet SHA256SUMS" || die "checksums differ on the target; left in .incoming/$run"
  moves=
  for f in "${sent[@]}"; do moves+="mv -f -- .incoming/$run/$f $f && "; done
  there "${moves}rm -rf -- .incoming/$run"
  log "sent ${sent[*]} ($(du -sh "$stage" | cut -f1))"
else
  log "nothing new: $newest is already there"
fi
if [ -f "$stage/db/$newest.age" ]; then echo "$newest" > "$state/last-copy"; fi
if [ -f "$stage/config/config-$day.tar.gz.age" ]; then echo "$day" > "$state/last-config"; fi

# 5. Prune there, only after a good upload. Names sort by time, newest last.
keep_set() { # reads names, prints those to keep
  local names=() n t d m
  mapfile -t names < <(sort -r)
  local -A keep=() last_day=() last_month=()
  for n in "${names[@]}"; do
    t=$(copy_time "$n")
    d=$(date -u -d "@$t" +%Y%m%d); m=${d:0:6}
    if (( now - t < 48 * 3600 )); then keep[$n]=1; fi
    if [ -z "${last_day[$d]:-}" ]; then
      last_day[$d]=1
      if (( now - t < keep_days * 86400 )); then keep[$n]=1; fi
    fi
    if [ -z "${last_month[$m]:-}" ] && (( ${#last_month[@]} < keep_months )); then
      last_month[$m]=1; keep[$n]=1
    fi
  done
  for n in "${!keep[@]}"; do echo "$n"; done
}
mapfile -t listed < <(there "ls -1 db" | sed -n 's/^\(vimchallenge-[0-9]\{8\}T[0-9]\{6\}Z\(-release\)\?\.db\)\.age$/\1/p')
kept=()
if (( ${#listed[@]} )); then mapfile -t kept < <(printf '%s\n' "${listed[@]}" | keep_set); fi
drop=()
for n in "${listed[@]}"; do
  [[ " ${kept[*]} " == *" $n "* ]] || drop+=("db/$n.age" "db/$n.sha256")
done
# Configuration: the days to keep, and the last of each of the months to keep.
mapfile -t configs < <(there "ls -1 config" | sed -n 's/^config-\([0-9]\{8\}\)\.tar\.gz\.age$/\1/p' | sort -r)
declare -A config_months=()
for d in "${configs[@]}"; do
  t=$(date -u -d "${d:0:4}-${d:4:2}-${d:6:2}" +%s)
  if (( now - t < keep_days * 86400 )); then config_months[${d:0:6}]=1; continue; fi
  if [ -z "${config_months[${d:0:6}]:-}" ] && (( ${#config_months[@]} < keep_months )); then
    config_months[${d:0:6}]=1; continue
  fi
  drop+=("config/config-$d.tar.gz.age")
done
if (( ${#drop[@]} )); then
  there "rm -f -- ${drop[*]}"
  log "pruned ${#drop[@]} file(s)"
fi
there "find .incoming -mindepth 1 -maxdepth 1 -mtime +2 -exec rm -rf {} +" || true

echo "$now" > "$state/last-success"
chmod 0644 "$state/last-success" "$state/last-copy" 2>/dev/null || true
log "done: ${#listed[@]} copies there before pruning"
