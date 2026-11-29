/**
 * Checks a running release, from the outside: whether it works (functional) and whether it is safe
 * to face the internet (security). Run it after every release, once the services are restarted:
 *
 *   node --disable-warning=ExperimentalWarning packages/deploycheck/src/run.ts --url http://127.0.0.1:3100 \
 *     [--public-url https://vimchallenge.com] [--judge-url http://127.0.0.1:3101] [--release <commit>] \
 *     [--only functional|security] [--grep <text>] [--no-rate-limits] [--json result.json]
 *
 * deploy/check.sh runs it on the host with the values of the installed services. It exits with 0
 * when nothing failed (warnings and skipped checks do not count), 1 when a check failed, 2 on bad
 * arguments. It leaves nothing behind but one finished room of guests (deleted after a week by the
 * site), and uses up this address's allowance of judge runs for a minute (--no-rate-limits spares it).
 */
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { functionalChecks } from './functional.ts';
import { leaveSharedRoom } from './guest.ts';
import { runChecks, type Outcome, type Result, type Site } from './harness.ts';
import { securityChecks } from './security.ts';

const { values: args } = parseArgs({
  options: {
    url: { type: 'string' },
    'public-url': { type: 'string' },
    'judge-url': { type: 'string' },
    release: { type: 'string' },
    only: { type: 'string' },
    grep: { type: 'string' },
    'no-rate-limits': { type: 'boolean', default: false },
    timeout: { type: 'string', default: '10000' },
    json: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

const usage = `usage: run.ts --url <site> [--public-url <PUBLIC_URL>] [--judge-url <judge>] [--release <commit>]
              [--only functional|security] [--grep <text>] [--no-rate-limits] [--timeout <ms>] [--json <file>]`;
if (args.help || !args.url) {
  console.error(usage);
  process.exit(args.help ? 0 : 2);
}
if (args.only && !['functional', 'security'].includes(args.only)) {
  console.error(`--only must be functional or security\n${usage}`);
  process.exit(2);
}

const url = new URL(args.url);
const site: Site = {
  url,
  publicUrl: new URL(args['public-url'] ?? url.origin),
  judgeUrl: args['judge-url'] ? new URL(args['judge-url']) : undefined,
  release: args.release,
  rateLimits: !args['no-rate-limits'],
  timeoutMs: Number(args.timeout),
};

let checks = [...functionalChecks(), ...securityChecks()];
if (args.only) checks = checks.filter((c) => c.group === args.only);
if (args.grep) checks = checks.filter((c) => c.name.toLowerCase().includes(args.grep!.toLowerCase()));

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: number, s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const MARK: Record<Outcome, string> = { pass: paint(32, 'PASS'), fail: paint(31, 'FAIL'), warn: paint(33, 'WARN'), skip: paint(90, 'SKIP') };

console.log(`Checking ${site.url.origin}${site.publicUrl.origin !== site.url.origin ? ` as ${site.publicUrl.origin}` : ''}: ${checks.length} checks\n`);
let group = '';
const started = Date.now();
const results = await runChecks(checks, site, (r: Result) => {
  if (r.group !== group) {
    group = r.group;
    console.log(paint(1, `${group[0]!.toUpperCase()}${group.slice(1)}`));
  }
  const detail = r.detail ? paint(r.outcome === 'pass' ? 90 : 0, ` — ${r.detail}`) : '';
  console.log(`  ${MARK[r.outcome]} ${r.name}${detail} ${paint(90, `(${r.ms} ms)`)}`);
});

await leaveSharedRoom();

const count = (o: Outcome) => results.filter((r) => r.outcome === o).length;
const failed = count('fail');
console.log(
  `\n${failed ? paint(31, `${failed} failed`) : paint(32, 'all passed')}: ${count('pass')} passed, ${count('warn')} warnings, ${count('skip')} skipped, ${failed} failed in ${((Date.now() - started) / 1000).toFixed(1)} s`,
);

if (args.json) {
  writeFileSync(
    args.json,
    `${JSON.stringify({ site: site.url.href, publicUrl: site.publicUrl.href, at: new Date(started).toISOString(), results }, null, 2)}\n`,
  );
}
process.exit(failed ? 1 : 0);
