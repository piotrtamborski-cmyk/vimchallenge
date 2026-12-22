# Deployment

Two systemd services on an Ubuntu 24.04 host (an LXC container works), run from the same release:

| Service | Listens on | What |
|---|---|---|
| `vimchallenge-web` | `127.0.0.1:3100` | The Next.js app: pages, tasks, accounts, live rooms, the daily challenge and leaderboards, `/api/judge` (forwards to the judge, rate-limited per visitor, saves the solves of signed-in players), `/api/health`. Visitors reach it through the Cloudflare Tunnel. |
| `vimchallenge-judge` | `127.0.0.1:3101` | The judge (`packages/judge`): replays key logs in worker threads under time and memory limits. Only the web app calls it. Stores nothing. |

The web app keeps accounts and rooms in one SQLite file, `/var/lib/vimchallenge/accounts.db` (Node's
built-in `node:sqlite`, no database server). Rooms run inside the web app: their state is in the
database, and pages follow them over Server-Sent Events, which pass through the tunnel like any
response (a message every 20 seconds keeps the connection open). The daily challenge needs no timer
either: a day is settled by the first request after its last run could have ended. `vimchallenge-backup.timer` copies it every hour to
`/var/backups/vimchallenge`. Releases live in the home directory of the `vimchallenge` user:

```text
/home/vimchallenge/
  current -> releases/20261125-100341-cb1bcf09c9ff     what the services run
  releases/
    20261125-100341-cb1bcf09c9ff/   a clone of the repository with its node_modules and build
    20261124-…/                     the previous release, for rollback
```

`deploy/release.sh` makes a new release next to the running one, copies the database, and moves
`current` only when the build succeeded, so the site keeps serving until the services are restarted
(about two seconds); `deploy/rollback.sh` moves it back.

Files in `deploy/systemd/`:

| File | Installed as | What |
|---|---|---|
| `vimchallenge-web.service`, `vimchallenge-judge.service` | `/etc/systemd/system/` | The services: user, port, memory cap, journal rate limit, the web app's database directory and secrets file. The judge may connect to localhost only. |
| `vimchallenge-backup.service`, `vimchallenge-backup.timer` | `/etc/systemd/system/` | The database copy, every hour; every copy is kept for two days, then the last of each day, for 14 days. |
| `vimchallenge-offsite.service`, `vimchallenge-offsite.timer` | `/etc/systemd/system/` | The newest copy and the server's configuration, encrypted with age, to another machine every hour (`deploy/offsite.sh`). Idle until `/etc/vimchallenge/offsite.env` exists. |
| `sandbox.conf` | `/etc/systemd/system/<service>.service.d/` for both services | No privileges or capabilities, a system call filter. Works in LXC. |
| `sandbox-mounts.conf` | same directories | Read-only file system (except the database directory), private `/tmp` and `/dev`. Needs mount namespaces, which some LXC containers refuse. |

Commands run as root unless they say otherwise.

## 1. Node.js 22.18 or newer, git

The judge runs the TypeScript sources directly, which needs Node 22.18+ at `/usr/bin/node`.

```bash
node -v
git --version
```

If Node is older or missing, install Node 22 from NodeSource (`curl -fsSL https://deb.nodesource.com/setup_22.x | bash -`,
then `apt install -y nodejs`), which gives the latest 22.x.

## 2. User and directories

```bash
adduser --disabled-password --gecos "" vimchallenge
install -d -o vimchallenge -g vimchallenge -m 0750 /var/backups/vimchallenge
install -d -m 0700 /etc/vimchallenge
ss -ltn | grep -E ':310[01]\b'      # prints nothing: both ports are free
```

## 3. First release

The script comes with the repository, so the first run uses a temporary clone:

```bash
sudo -u vimchallenge -H bash -c 'git clone -q --depth 1 https://github.com/piotrtamborski-cmyk/vimchallenge.git /tmp/vc-bootstrap && bash /tmp/vc-bootstrap/deploy/release.sh; rm -rf /tmp/vc-bootstrap'
```

It clones `main` into `~/releases/`, runs `npm ci` and `npm run build`, and points `~/current` at it.
That takes about half a minute and 700 MB of disk per release. If `next build` is killed for lack of
memory, run it with `NODE_OPTIONS=--max-old-space-size=1024` in front of `bash`.

**On a host shared with another site**, keep the build from taking the memory and processor that
site needs. It passes in 1000 MB and is killed in 700 MB, so have about 1300 MB available
(`free -m`). As root, with a limit and a low processor share:

```bash
systemd-run --wait --pipe --uid=vimchallenge --gid=vimchallenge -p MemoryMax=1100M -p CPUWeight=20 \
  -E HOME=/home/vimchallenge -p WorkingDirectory=/home/vimchallenge \
  bash -c 'git clone -q --depth 1 https://github.com/piotrtamborski-cmyk/vimchallenge.git /tmp/vc-bootstrap && bash /tmp/vc-bootstrap/deploy/release.sh'
readlink /home/vimchallenge/current && rm -rf /tmp/vc-bootstrap
```

Later releases the same way, with `bash /home/vimchallenge/current/deploy/release.sh` as the command.

## 4. Services and sandbox

```bash
cd /home/vimchallenge/current/deploy/systemd
cp vimchallenge-web.service vimchallenge-judge.service vimchallenge-backup.service vimchallenge-backup.timer \
  vimchallenge-offsite.service vimchallenge-offsite.timer /etc/systemd/system/
for s in vimchallenge-web vimchallenge-judge; do
  mkdir -p /etc/systemd/system/$s.service.d
  cp sandbox.conf sandbox-mounts.conf /etc/systemd/system/$s.service.d/
done
systemd-analyze verify /etc/systemd/system/vimchallenge-{web,judge,backup,offsite}.service /etc/systemd/system/vimchallenge-{backup,offsite}.timer
systemctl daemon-reload
systemctl enable --now vimchallenge-judge vimchallenge-web vimchallenge-backup.timer
systemctl status vimchallenge-judge vimchallenge-web --no-pager
```

`verify` prints nothing when the files are valid. Both services should be `active (running)`; the
judge logs `judge on http://127.0.0.1:3101 with 1 workers`, the web app `Ready in …`. The web app
creates `/var/lib/vimchallenge/accounts.db` the first time it needs it.

On a host shared with another site, also give the services a smaller share of the processor than the
100 every service has by default. It counts only when the processor is busy: one check may take
the judge 2 seconds, and on a single core a few visitors could otherwise slow the other site down.

```bash
printf '[Service]\nCPUWeight=50\n' > /etc/systemd/system/vimchallenge-web.service.d/cpu.conf
printf '[Service]\nCPUWeight=25\n' > /etc/systemd/system/vimchallenge-judge.service.d/cpu.conf
systemctl daemon-reload && systemctl restart vimchallenge-judge vimchallenge-web
systemctl show vimchallenge-web vimchallenge-judge -p CPUWeight
```

If a service fails with `status=226/NAMESPACE`, the container does not allow mount namespaces. Remove
that drop-in from both services and keep the rest of the sandbox:

```bash
rm /etc/systemd/system/vimchallenge-{web,judge}.service.d/sandbox-mounts.conf
systemctl daemon-reload && systemctl restart vimchallenge-judge vimchallenge-web
```

If one still fails, `journalctl -u <service> -n 50` shows why. Removing `sandbox.conf` too brings it to
the plain service.

## 5. Public hostname

**Start closed.** Before the name exists, add a rule under **Security → Security rules** (a custom
WAF rule) for the zone that blocks everyone except your own address:

```text
not ip.src in {203.0.113.7}
```

Install, sign in and run the checks and the [load test](#load-test) behind it, then disable the rule
to open the site. Keep it: enabling it again closes the site at once. While it is on, the second half
of `check.sh` (through the public address) fails on the host, whose address is blocked too; run
`run.ts --url https://vimchallenge.com` from the address you let in instead.

**Zone settings.** Turn on *Always Use HTTPS* (off by default). Leave off *Rocket Loader*, *Email
Address Obfuscation*, *Bot Fight Mode* and the automatic setup of *Web Analytics*: they put
scripts into the pages or change them, which the Content Security Policy blocks or React trips over,
Bot Fight Mode may also stop the checks, and the privacy page promises no analytics.

**A tunnel set up in the dashboard:** **Zero Trust → Networks → Tunnels**, open the tunnel that already runs on
this host, **Public Hostname → Add a public hostname**:

| Field | Value |
|---|---|
| Subdomain | *(empty)* |
| Domain | `vimchallenge.com` |
| Type | `HTTP` |
| URL | `127.0.0.1:3100` |

Cloudflare creates the proxied DNS record for the name.

**A tunnel with a configuration file** (`/etc/cloudflared/config.yml`; the dashboard then cannot edit
it): copy the file first, and add the name to `ingress` above the last rule, which catches the rest:

```yaml
  - hostname: vimchallenge.com
    service: http://127.0.0.1:3100
  - service: http_status:404
```

```bash
cloudflared tunnel ingress validate && systemctl restart cloudflared
```

The restart interrupts every site of that tunnel for a few seconds. Then add the DNS record by hand:
`CNAME`, name `@`, target `<tunnel id>.cfargotunnel.com` (the id is the `tunnel:` line of the file),
proxied. `cloudflared tunnel route dns` works in the zone its certificate was made for, so with a
tunnel made for another site the record could end up there.

The judge gets no hostname. For `www`, add a
proxied `CNAME www → vimchallenge.com` and a redirect rule to the apex, as for the other sites.

The web unit sets `CLIENT_IP_HEADER=cf-connecting-ip`: behind the tunnel every request comes from
`cloudflared`, and only that header tells visitors apart for the rate limits. It also sets
`PUBLIC_URL=https://vimchallenge.com`, from which links in emails and OAuth redirects are built; a
site on another address (staging) sets its own with `systemctl edit vimchallenge-web`.

## 6. Sign-in

Players sign in with GitHub, Google or a link sent by email; each method works once its secrets are
in `/etc/vimchallenge/web.env`, and the sign-in page offers only those that are set. Without the file
the site works, but nobody can sign in. Each environment (staging, production) needs its own OAuth
clients, because the redirect address is part of them.

**GitHub.** On github.com: **Settings → Developer settings → OAuth Apps → New OAuth App**:

| Field | Value |
|---|---|
| Application name | `vimchallenge` |
| Homepage URL | `https://vimchallenge.com` |
| Authorization callback URL | `https://vimchallenge.com/api/auth/github/callback` |
| Enable Device Flow | off |

Then **Generate a new client secret**. The app asks for the `user:email` scope only: GitHub then tells
which addresses the player verified (used to spot a second account of the same person).

**Google.** In the Google Cloud console, a new project, then **Google Auth Platform**:

1. **Branding**: app name `vimchallenge`, support email, home page `https://vimchallenge.com`, privacy policy
   `https://vimchallenge.com/privacy`, authorised domain `vimchallenge.com`. No logo: with a logo Google
   reviews the app first.
2. **Audience**: External, then **Publish app** (to production). The app asks only for `openid` and
   `email`, which need no review.
3. **Clients → Create client**: Web application, authorised redirect URI
   `https://vimchallenge.com/api/auth/google/callback`. Note the client ID and secret.

**Email links** go out through [Resend](https://resend.com). **Domains → Add domain**: `vimchallenge.com`;
Resend lists DNS records (DKIM, and SPF/MX for its bounce subdomain) to add in Cloudflare DNS as they
are, DNS only. When the domain shows *Verified*, **API Keys → Create API key** with *Sending access*
for that domain only.

The secrets file, readable by root only (systemd reads it before starting the service as
`vimchallenge`):

```bash
install -m 0600 /dev/null /etc/vimchallenge/web.env
nano /etc/vimchallenge/web.env
```

```ini
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
GOOGLE_CLIENT_ID=....apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=...
RESEND_API_KEY=re_...
MAIL_FROM=vimchallenge <sign-in@vimchallenge.com>
SITE_OPERATOR=...
SITE_CONTACT=support@vimchallenge.com
```

`SITE_OPERATOR` (a person or a company) and `SITE_CONTACT` (an address that is read) say on the privacy
page who is responsible for the data. Without both the page leaves the section out, and `check.sh` warns.

```bash
systemctl restart vimchallenge-web
```

Leave out the lines of a method you do not use yet. Do not quote the values and do not `source` the
file in a shell: systemd reads it as `KEY=value` lines.

## 7. Check

```bash
curl -s localhost:3100/api/health
curl -s -o /dev/null -w '%{http_code}\n' localhost:3100/tasks/undo-a-change
curl -s -X POST localhost:3100/api/judge -H 'content-type: application/json' -H 'cf-connecting-ip: 192.0.2.1' -d '{"task":"undo-a-change","version":1,"keys":["x","u"]}'
curl -s -X POST localhost:3101/v1/judge -H 'content-type: application/json' -d '{"task":"undo-a-change","version":1,"keys":["9","9","9","9","9","i","x","<Esc>"]}'
```

Expected: `{"ok":true,"release":"<commit>","judge":"up","accounts":"ok"}` (the judge needs a second
or two after a start to say `up`); `200`; `"verdict":"passed"` with `"saved":false,"signedIn":false`;
and `"verdict":"rejected","reason":"time"` after about 2 seconds: that run would keep the engine busy
for a minute, so its worker is stopped and replaced.

Then open https://vimchallenge.com: solve a task and press Check, and the page should say *Confirmed
by the server*. Start a room in one browser and join it from another (or a private window); after
both press *I'm ready* and the host starts, both should see the countdown and the same task at the
same moment, without reloading. The live stream should print a `data:` line at once and another
within 20 seconds:

```bash
curl -s -N https://vimchallenge.com/api/rooms/<code>/events | cut -c1-80
``` Sign in with each method you set up; the name in the top right opens the account
page, which lists the solved task after another Check. Connect a second method there, sign out, and
sign in with it: the same account and progress come back.

`curl -sI https://vimchallenge.com | grep -i -E 'content-security|x-frame|strict-transport'` shows the
security headers; the browser console should show no Content Security Policy errors.

```bash
systemd-analyze security vimchallenge-web vimchallenge-judge --no-pager | grep Overall
systemctl show vimchallenge-web vimchallenge-judge -p MemoryCurrent -p MemoryMax
cat /sys/fs/cgroup/system.slice/vimchallenge-*.service/memory.max
systemctl start vimchallenge-backup && ls -l /var/backups/vimchallenge
```

With both drop-ins the exposure level is low (1.7 for each, measured under systemd 255 before the web
app was allowed to connect out to the sign-in providers; expect a little more for it now). Idle, the web app takes about 50 MB and the judge
about 130 MB. `memory.max` shows the cap in bytes when it is enforced; `max` or a missing file means
the container does not delegate the memory controller, and only the services' own heap limits apply.
The backup prints nothing when the database does not exist yet (nobody has signed in).

## A test server on the home network

The same release can run as a test on a machine in the home network, without Cloudflare: the web app
then listens on the network, builds links from the address you open, and uses the connection's own
address for the rate limits. A drop-in next to the sandbox does it, e.g. for a machine reached at
`http://test-box:3100`:

```ini
# /etc/systemd/system/vimchallenge-web.service.d/test-lan.conf
[Service]
Environment=PUBLIC_URL=http://test-box:3100
Environment=CLIENT_IP_HEADER=x-vc-client-address
Environment=MAIL_TO_LOG=1
ExecStart=
ExecStart=/usr/bin/node --max-old-space-size=192 --disable-warning=ExperimentalWarning --import /home/vimchallenge/current/deploy/request-guard.ts --import /home/vimchallenge/current/deploy/client-address.ts /home/vimchallenge/current/node_modules/next/dist/bin/next start -H 0.0.0.0 -p 3100
```

With no proxy in front, nothing else tells visitors apart that they cannot forge: Next.js keeps an
`X-Forwarded-For` the visitor sent, and fills it in from the connection only when there is none.
`deploy/client-address.ts`, loaded before Next.js, writes the connection's address into
`x-vc-client-address` on every request (replacing one the visitor sent), and `CLIENT_IP_HEADER`
names it. Without those two lines anyone on the network could escape the rate limits, which the
check *forged client-address headers* reports as a failure (see [Checking a release](#checking-a-release)).
`deploy/request-guard.ts` is loaded by the production unit too: it answers a path with broken
percent-encoding (`/tasks/%ff`) with 400, where Next.js would fail with a bare 500.

With `MAIL_TO_LOG=1` and no Resend, *Email me a link* prints the message to the journal; open the link
from there:

```bash
journalctl -u vimchallenge-web -n 50 --no-pager | grep 'sign-in/email' | tail -1
```

Google sign-in needs HTTPS (or `localhost`), so it does not work on such a test; GitHub does, with a
callback on the test address.

## Releases

New release of `main` (or another branch or tag as the argument), then restart onto it and check it:

```bash
sudo -u vimchallenge -H bash ~vimchallenge/current/deploy/release.sh
systemctl restart vimchallenge-judge vimchallenge-web
sudo -u vimchallenge -H bash ~vimchallenge/current/deploy/check.sh
```

`check.sh` runs the release's checks (next section) and ends with *passed its checks* or with the
rollback to run.

A failed build leaves `~/current` unchanged and prints where the broken release is. Before switching,
the script copies the database to `/var/backups/vimchallenge` (a failed copy stops the release). It
keeps the two newest releases and never deletes one a running service still works in. When a
release changes `deploy/systemd/`, copy the changed files again as in step 4 and run
`systemctl daemon-reload` before the restart.

### Checking a release

`deploy/check.sh` runs `packages/deploycheck` twice: against the services on this host
(`127.0.0.1:3100`, the judge on `127.0.0.1:3101`), then through the public address from the web
unit's `PUBLIC_URL` (the tunnel, or the network on a test server). It takes about a minute:

| Group | What it checks |
|---|---|
| Functional | `/api/health` (judge up, database answers, the commit of `~/current`); every page renders: the main pages, each task and its variants, each lesson and its first exercise, each leaderboard period; 404s; language redirects; static files cached for good; the judge passes, fails, refuses old versions and stops a run at its time limit; every text of every task passes on the judge (on the host only); the daily set is out and hides its tasks; two guests play a room round by round, over the event stream, to the end. |
| Security | Headers on every page (CSP with a fresh nonce on every script, no `unsafe-eval`, `frame-ancestors 'none'`, `X-Frame-Options`, `nosniff`, HSTS on HTTPS) and on the API (JSON, `no-store`); no CORS; cookie flags (`HttpOnly`, `SameSite`, `Secure` and `__Host-` on HTTPS); every write refuses another Origin, `null`, none, and a look-alike; JSON endpoints refuse other content types; actions without an identity; outsiders in a room; names with markup; body limits (declared and chunked), malformed JSON, the judge's key cap; open redirects after sign-in; a forged Host; OAuth callbacks and email links with forged state; reflected text escaped; no stack traces, paths or secrets in errors; no files outside the app (`.env`, `.git`, the database, `..`); no source maps or development endpoints; methods; the judge port closed to the network; HTTP to HTTPS; the judge's rate limit, also with forged `X-Forwarded-For`, `CF-Connecting-IP` and the like (through the public address only; Cloudflare refusing the last one itself counts). |

Each check prints `PASS`, `FAIL`, `WARN` (worth a look, not a reason to roll back) or `SKIP` with the
reason (HSTS over HTTP, the network checks on the host). The script exits with 1 when one failed,
and keeps each run's results as JSON in `~vimchallenge/checks/`. Options after the script go to
`run.ts`: `--only security`, `--grep cookie`, `--no-rate-limits`.

The checks leave one finished room of two guests (the site deletes it after a week) and use up the
judge's allowance of the host's address for about a minute. From another machine, e.g. a test server:

```bash
node --disable-warning=ExperimentalWarning packages/deploycheck/src/run.ts --url http://test-box:3100 --release <commit>
```

CI runs the same checks on every push against the built site on `localhost`.

### Rolling back

Rollback to the newest complete release before the current one:

```bash
sudo -u vimchallenge -H bash ~vimchallenge/current/deploy/rollback.sh
systemctl restart vimchallenge-judge vimchallenge-web
```

A release may add to the database's schema, which it does when it first opens it. Each change of
schema says which older releases can still use the database (`READERS` in
`packages/accounts/src/db.ts`). An added table or column keeps them working; then the rollback
simply switches. When the older release cannot use the database, or predates that record (before
schema 4), `rollback.sh` does not switch. Instead, it names the copy that `release.sh` made just before
the current release was installed (`~/current/.backup-before`). That copy has to come back first, and
everything written since it was made is lost:

```bash
systemctl stop vimchallenge-web vimchallenge-judge
cd /var/lib/vimchallenge
# Keep the newer database, with its write-ahead log, to look at later.
mv accounts.db accounts.db.newer; [ -e accounts.db-wal ] && mv accounts.db-wal accounts.db.newer-wal; rm -f accounts.db-shm
install -o vimchallenge -g vimchallenge -m 0600 "$(cat ~vimchallenge/current/.backup-before)" accounts.db
sudo -u vimchallenge -H bash ~vimchallenge/current/deploy/rollback.sh
systemctl start vimchallenge-judge vimchallenge-web
```

To see beforehand whether a release can use the database:
`node packages/accounts/src/schema.ts /var/lib/vimchallenge/accounts.db <release directory>`.

A restart drops runs the judge is replaying at that moment; the page then says the server check is not
available, and the solve still counts in training.

## Backups and restore

`vimchallenge-backup.timer` runs at 17 minutes past every hour (and after a boot that missed one), so a
failure loses at most about an hour of changes. Each copy is a complete SQLite file,
`vimchallenge-<UTC time>.db`, checked with `PRAGMA integrity_check` before it is kept. Every copy stays
for 48 hours; after that only the last copy of each UTC day stays, and none past 14 days. `release.sh`
makes its own copy just before it switches releases, `vimchallenge-<UTC time>-release.db`, and that one
stays the full 14 days: it is the database the previous release can read (see Rolling back). That is
about 60 copies at a time. They are on the same host as the database, so they do not survive losing
it: [Off-host copies](#off-host-copies) sends them elsewhere.
`journalctl -u vimchallenge-backup` shows each run; a failed one leaves the unit `failed`.

To restore a copy:

```bash
systemctl stop vimchallenge-web
cd /var/lib/vimchallenge
mv accounts.db accounts.db.broken; [ -e accounts.db-wal ] && mv accounts.db-wal accounts.db.broken-wal; rm -f accounts.db-shm
install -o vimchallenge -g vimchallenge -m 0600 /var/backups/vimchallenge/vimchallenge-<time>.db accounts.db
systemctl start vimchallenge-web
```

Sign-ins and solves after that copy are lost; sessions made since then end. The latest changes
live in `accounts.db-wal` until SQLite folds them into the main file, which may be hours later.
So the main file alone is never a backup, and the write-ahead log moves together with it. The
copies of `backup.ts` are complete on their own.

### Restore drill

Every copy should open and give the same leaderboards as the site. Practise this on the host, without
touching the live database, at least once before launch and after each change of schema:

```bash
cd /home/vimchallenge/current
sudo -u vimchallenge node --disable-warning=ExperimentalWarning packages/daily/src/restore-check.ts \
  "$(ls -1 /var/backups/vimchallenge/vimchallenge-*.db | tail -1)" /var/lib/vimchallenge/accounts.db
```

The script works on a scratch copy of the backup:
1. It opens the copy as this release would, migrating it if it is older, and checks it.
2. It counts every table beside the live one.
3. It compares every daily, weekly, monthly and all-time table with the same table rebuilt from the
   stored attempts.

It prints how long the restore took, and exits with 1 when the copy is damaged or a table
differs. The live side has more rows when the site changed since the copy. For the recovery-point and
recovery-time targets (2 h and 4 h to begin with), note the age of the newest copy
(`ls -l /var/backups/vimchallenge | tail -2`) and how long the steps above take by hand.

## Off-host copies

`vimchallenge-offsite.timer` runs `deploy/offsite.sh` at 37 minutes past every hour, after the hourly
copy. It sends the newest copy to another machine, and once a day a bundle of the server's
configuration that git does not have: `/etc/vimchallenge` (the sign-in secrets), the `vimchallenge-*`
units and drop-ins, and the cloudflared configuration and tunnel credentials. Everything is encrypted
with [age](https://age-encryption.org) before it leaves the host. The host keeps only the public key,
so neither the host nor the other machine can read the copies. If the host is lost, at most about two
hours of changes are lost (the recovery-point target).

On the other machine, under the directory you choose:

```text
db/vimchallenge-<UTC time>.db.age       the copy, encrypted
db/vimchallenge-<UTC time>.db.sha256    checksum of the copy before encryption
config/config-<UTC day>.tar.gz.age      the configuration, with MANIFEST.txt (release, timers)
```

Each file goes to `.incoming/` first and is moved into place only when its checksum matches there.
Every copy stays for 48 hours, then the last copy of each day for 14 days, as on the host: the privacy
page says that deleted data leaves the copies within two weeks. `OFFSITE_KEEP_DAYS` and
`OFFSITE_KEEP_MONTHS` (the last copy of each month, none by default) keep them longer; change that text
first. Pruning runs only after a verified upload. That is about 60 copies; a copy compresses poorly once encrypted, so plan for 60 times the
database size.

**The key pair.** Make it on your own computer, not on a server:

```bash
age-keygen -o vimchallenge-offsite.agekey    # prints the public key: age1…
```

Put the private key file in your password manager, and keep a printed copy. Then delete the loose
file. Without it the off-host copies cannot be read; the copies on the host do not need it.

**The other machine** needs ssh, `rsync` and `sha256sum`, and an account the host may write to with
a key of its own. A storage box, another server or a home machine will do, as long as it does not
share a failure with the host. Restrict the key there as far as it allows. Then, on the host:

```bash
apt install -y age rsync
ssh-keygen -t ed25519 -N '' -C vimchallenge-offsite -f /etc/vimchallenge/offsite-key
cat /etc/vimchallenge/offsite-key.pub                 # add it to the account on the other machine
install -m 0644 /dev/stdin /etc/vimchallenge/offsite-recipients.txt <<'EOF'
# public key of vimchallenge-offsite.agekey; the private half is off the servers
age1…
EOF
install -m 0600 /dev/stdin /etc/vimchallenge/offsite.env <<'EOF'
OFFSITE_TARGET=user@backup-host:vimchallenge
EOF
```

`OFFSITE_TARGET` is `user@host:directory` (the directory is relative to that account's home), or an
absolute directory on a mounted disk. `OFFSITE_SSH_PORT` sets another port; `OFFSITE_SSH_KEY` and
`OFFSITE_RECIPIENTS` point elsewhere than the files above. The first connection records the other
machine's host key in `/var/lib/vimchallenge-offsite/known_hosts`.

```bash
systemctl start vimchallenge-offsite.service
journalctl -u vimchallenge-offsite -n 20 --no-pager    # offsite: sent … / done
systemctl enable --now vimchallenge-offsite.timer
```

A run fails when the newest copy on the host is more than 3 hours old (`OFFSITE_MAX_AGE_HOURS`),
so it does not hide a broken hourly backup. After that it checks the newest copy against what is
already sent and sends nothing new until there is a new copy.

**Read a copy back, once now and then after each change of key.** An encrypted copy nobody has
decrypted is not a backup. On your own computer, with the private key:

```bash
rsync -a user@backup-host:vimchallenge/db/vimchallenge-<time>.db.{age,sha256} .
age -d -i vimchallenge-offsite.agekey -o vimchallenge-<time>.db vimchallenge-<time>.db.age
sha256sum -c vimchallenge-<time>.db.sha256
rsync -a user@backup-host:vimchallenge/config/config-<day>.tar.gz.age .
age -d -i vimchallenge-offsite.agekey config-<day>.tar.gz.age | tar -tzvf -    # look; extract into an empty directory, never over /
```

Then run the [restore drill](#restore-drill) on the decrypted copy: put it on the host (or on a new
one), as root, in a directory the service user can read, and pass that path instead of the newest
local copy. To restore from it, follow [Backups and restore](#backups-and-restore) with that file.

Check now, not during an incident, that you can log in to the other machine without this host.
Note how next to the private key.

## Daily challenge corrections

When a task of a day's set turns out to be faulty (a wrong goal, a judge fault), take it out of that
day for everyone. The day's entries are rebuilt, and with them the daily, weekly, monthly and
all-time tables; the entries before are kept with the correction. Run it as the service user, with
the day (UTC) and the task's position in the set (1 to 5):

```bash
cd /home/vimchallenge/current
sudo -u vimchallenge node --disable-warning=ExperimentalWarning packages/daily/src/admin.ts /var/lib/vimchallenge/accounts.db show 2026-12-01
sudo -u vimchallenge node --disable-warning=ExperimentalWarning packages/daily/src/admin.ts /var/lib/vimchallenge/accounts.db void 2026-12-01 3 "wrong expected text"
```

`restore` undoes a void with the same arguments; `rebuild <day>` works out a day's entries again from
its attempts (after restoring a backup, say). The web app reads the tables straight from the entries,
so it shows the change at once; there is nothing to restart.

## What to watch

| What | How | Look for |
|---|---|---|
| Both services up, the release | `curl -s localhost:3100/api/health` | `"ok":true`, `"judge":"up"`, `"accounts":"ok"`, the expected commit |
| The judge's pool | `curl -s localhost:3101/healthz` | busy workers and the queue; a queue that does not drain means more checks than workers |
| Memory and CPU of each service | `systemctl show -p MemoryCurrent,MemoryPeak,CPUUsageNSec vimchallenge-web vimchallenge-judge` | memory well under `MemoryMax` (web 400 MB, judge 350 MB); CPU seconds per minute |
| Disk | `df -h /home /var/lib /var/backups` | room for two releases (about 700 MB each) and about 60 copies of the database |
| Backups | `systemctl list-timers vimchallenge-backup.timer`, `journalctl -u vimchallenge-backup -n 5` | a copy every hour, none `failed` |
| Off-host copies | `bash ~vimchallenge/current/deploy/offsite.sh --status` | `last good run N minutes ago`; it exits with 1 past 3 hours |
| Errors | `journalctl -u vimchallenge-web -u vimchallenge-judge -p warning --since -1h` | judge timeouts, sign-in failures, database errors |
| Check times | the judge's log lines (time per request) | most well under 500 ms |
| Open connections | `ss -tn state established '( sport = :3100 )' \| wc -l` | about one per open room or daily page; room streams stop at 1000 (`ROOM_STREAMS_TOTAL`) |

## Load test

`packages/loadtest/src/rooms.ts` plays rooms against a running site from another machine. Each
simulated guest keeps the room's event stream open, types each round's published solution in key
packets, and checks it. It measures:
- the time from a check to its verdict;
- the time from a solver's check to every other player's stream showing the solve;
- errors.

The launch test is 10 rooms of 8 players for 30 minutes. Targets: 95% of verdicts within 500 ms, 95%
of solves shown to the others within 1 s.

The site limits new rooms and joins per client address, and all simulated players come from one
machine. For the test only, let the web app take each player's address from a header the tool sends:

```ini
# /etc/systemd/system/vimchallenge-web.service.d/zz-loadtest.conf: remove after the test
[Service]
Environment=CLIENT_IP_HEADER=x-loadtest-client
```

Drop-ins apply in the order of their names, so the name has to sort after any other that sets
`CLIENT_IP_HEADER` (such as `test-lan.conf`). `systemctl show -p Environment vimchallenge-web`
shows the value in force.

Never on a public site: anyone could then pick their own address and escape the limits. Then:

```bash
node --disable-warning=ExperimentalWarning packages/loadtest/src/rooms.ts --url http://test-box:3100 \
  --rooms 10 --players 8 --minutes 30 --client-header x-loadtest-client --out loadtest.json
```

While it runs, watch the host as in "What to watch", for example every 10 seconds:
`while sleep 10; do date +%T; systemctl show -p MemoryCurrent,CPUUsageNSec vimchallenge-web vimchallenge-judge; curl -s localhost:3101/healthz; echo; done`.
Restarting both services in the middle of a match is part of the drill. The rooms carry on with the
same round after the restart, and the tool counts the reconnects. Ctrl+C stops it after the matches
under way.

Page speed, from a machine with Chromium:

```bash
node --disable-warning=ExperimentalWarning packages/loadtest/src/pages.ts --url http://test-box:3100 --out pages.json
```

It loads each main page with an empty cache, as a desktop and as a phone (CPU four times slower,
slow 4G), and reports LCP and CLS. Then it types into a task's editor at about twelve keys a second
and reports each key's time to the next paint, and how much of it the page's own handlers took.
Headless Chromium on a busy machine adds waiting of its own, so compare runs on the same machine.
Field data from real visits comes only after launch.

Accessibility, from a machine with Chromium, before a release that changes pages:

```bash
node --disable-warning=ExperimentalWarning packages/loadtest/src/a11y.ts --url http://localhost:3100 \
  --database apps/web/.data/vimchallenge.db --out a11y.json
```

It runs axe-core (WCAG 2.2 A and AA, and axe's best practices) on every main page and on the states
a player brings about: the task with its hint, keys and a failed check, a room's lobby, and, with
`--database` pointing at the database of a site on the same machine, the account page and the
daily challenge before and after starting. It does that at desktop and phone width, in the light
and the dark scheme. It also checks that the first Tab reaches the skip link, that Esc then Tab
leaves the editor, and that no page scrolls sideways at 320 px. `FAIL` lines are WCAG failures and
make it exit with 1. `REVIEW` lines are what axe could not decide, such as text over the editor's
cursor, and need a person to look. `--database` creates a signed-in player in that database, so do
not point it at a production site's database. How a screen reader announces a round or a result
still needs someone with one.

## Logs

```bash
journalctl -u vimchallenge-web -u vimchallenge-judge -f
```

The judge writes one line per request (method, path, status, task, verdict, time); the web app logs
errors only, such as a provider that refused a sign-in or an email that could not be sent. Neither
logs keys, addresses or tokens.

## Settings

`systemctl edit <service>` creates an override, e.g. for the judge:

```ini
[Service]
Environment=JUDGE_WORKERS=2
```

| Service | Variable | Default in the unit | Meaning |
|---|---|---|---|
| judge | `JUDGE_WORKERS` | `1` | Worker threads. One takes about 130 MB with the service; two about 250 MB. Raise `MemoryHigh`/`MemoryMax` with it. |
| judge | `PORT`, `HOST` | `3101`, `127.0.0.1` | Where the judge listens. Keep it on localhost. |
| web | `PUBLIC_URL` | `https://vimchallenge.com` | Where visitors reach the site: links in emails, OAuth redirects, the origin forms must come from. Cookies are `Secure` when it is `https`. |
| web | `DATABASE_PATH` | `/var/lib/vimchallenge/accounts.db` | The accounts database. |
| web | `JUDGE_URL` | `http://127.0.0.1:3101` | Where the web app finds the judge. |
| web | `CLIENT_IP_HEADER` | `cf-connecting-ip` | Header with the visitor's address, for the rate limits. |
| web | `JUDGE_RATE_BURST`, `JUDGE_RATE_PER_MINUTE` | `20`, `30` | Checks per visitor address on `/api/judge`. |
| web | `ROOM_STREAMS_PER_CLIENT`, `ROOM_STREAMS_TOTAL` | `50`, `1000` | Room event streams open at once per visitor address and in all (each holds about 0.1 MB); a room takes 64. A page refused one asks for the room every 4 seconds instead. Raise the first for a school behind one address. |
| web | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `RESEND_API_KEY`, `MAIL_FROM` | in `/etc/vimchallenge/web.env` | Sign-in methods (step 6). |
| web | `EMAIL_LINKS_PER_DAY` | `60` | Sign-in emails in 24 hours, to all addresses together. Keep it under what the mail provider allows, less what other sites of the same account send; Resend's free plan allows 100 a day. Past it, email sign-in says to try later or use another method, and the journal says why. |
| web | `SITE_OPERATOR`, `SITE_CONTACT` | in `/etc/vimchallenge/web.env` | Who runs the site and their email address, for the privacy page (step 6). |
| web | `MAIL_TO_LOG` | unset | `1` on a test server without Resend: sign-in links go to the journal instead of an inbox. Ignored when `PUBLIC_URL` is `https`: whoever reads the log could sign in as anyone. |

Run limits of the judge (keys, text size, time, worker heap) are part of its version and live in
`packages/judge/src/limits.ts`, not in the environment. Sign-in limits are in the code too: a session
ends after 30 days without a visit and after 180 days in any case; an email link works once within 15
minutes; an address gets at most 5 links an hour.

## Remove

```bash
systemctl disable --now vimchallenge-web vimchallenge-judge vimchallenge-backup.timer vimchallenge-offsite.timer
rm -r /etc/systemd/system/vimchallenge-{web,judge}.service /etc/systemd/system/vimchallenge-{web,judge}.service.d \
  /etc/systemd/system/vimchallenge-{backup,offsite}.{service,timer}
systemctl daemon-reload
```

Then remove the public hostname from the tunnel, and the user with `deluser --remove-home vimchallenge`.
The database (`/var/lib/vimchallenge`), its copies (`/var/backups/vimchallenge`) and the secrets
(`/etc/vimchallenge`) stay until you delete them; revoke the OAuth clients and the Resend key too.
The off-host copies stay on the other machine; remove the host's key from it.
