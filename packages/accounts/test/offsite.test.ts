import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// deploy/offsite.sh against a local directory, and over a stand-in for ssh that runs here.
const script = resolve(import.meta.dirname, '../../../deploy/offsite.sh');
const hasAge = spawnSync('age', ['--version']).status === 0 && spawnSync('rsync', ['--version']).status === 0;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'vc-offsite-'));
  dirs.push(dir);
  for (const d of ['backups', 'target', 'config']) mkdirSync(join(dir, d));
  const keygen = spawnSync('age-keygen', ['-o', join(dir, 'key')], { encoding: 'utf8' });
  writeFileSync(join(dir, 'recipients'), `# test key\n${/age1\w+/.exec(keygen.stderr)![0]}\n`);
  writeFileSync(join(dir, 'config', 'web.env'), 'RESEND_API_KEY=re_test\n');
  const env = {
    ...process.env,
    VC_BACKUPS: join(dir, 'backups'),
    VC_OFFSITE_STATE: join(dir, 'state'),
    OFFSITE_TARGET: join(dir, 'target'),
    OFFSITE_RECIPIENTS: join(dir, 'recipients'),
    VC_CONFIG_PATHS: join(dir, 'config'),
  };
  const run = (extra: Record<string, string> = {}, ...args: string[]) =>
    spawnSync('bash', [script, ...args], { env: { ...env, ...extra }, encoding: 'utf8' });
  return { dir, run };
}

const at = (iso: string) => String(Date.parse(iso) / 1000);
const decrypt = (dir: string, file: string) => execFileSync('age', ['-d', '-i', join(dir, 'key'), file]);

describe.skipIf(!hasAge)('offsite.sh', () => {
  it('sends the newest copy and the configuration encrypted, once', () => {
    const { dir, run } = setup();
    writeFileSync(join(dir, 'backups', 'vimchallenge-20261129T111700Z.db'), 'older');
    writeFileSync(join(dir, 'backups', 'vimchallenge-20261129T121700Z.db'), 'the database');
    const now = { VC_NOW: at('2026-11-29T12:20:00Z') };

    const first = run(now);
    expect(first.status, first.stderr).toBe(0);
    const db = join(dir, 'target', 'db');
    expect(readdirSync(db).sort()).toEqual(['vimchallenge-20261129T121700Z.db.age', 'vimchallenge-20261129T121700Z.db.sha256']);
    const age = join(db, 'vimchallenge-20261129T121700Z.db.age');
    expect(readFileSync(age).includes('the database')).toBe(false);
    expect(decrypt(dir, age).toString()).toBe('the database');
    expect(readFileSync(join(db, 'vimchallenge-20261129T121700Z.db.sha256'), 'utf8')).toMatch(/^[0-9a-f]{64}  vimchallenge-20261129T121700Z\.db\n$/);

    const bundle = join(dir, 'target', 'config', 'config-20261129.tar.gz.age');
    expect(readFileSync(bundle).includes('re_test')).toBe(false);
    const listing = execFileSync('tar', ['-tzf', '-'], { input: decrypt(dir, bundle), encoding: 'utf8' });
    expect(listing).toContain('config/web.env');
    expect(listing).toContain('MANIFEST.txt');
    expect(readdirSync(join(dir, 'target', '.incoming'))).toEqual([]);

    const again = run(now);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toContain('nothing new');

    expect(run(now, '--status').status).toBe(0);
    expect(run({ VC_NOW: at('2026-11-29T16:20:00Z') }, '--status').status).toBe(1);
  });

  it('fails without public keys, or when the newest copy is old', () => {
    const { dir, run } = setup();
    writeFileSync(join(dir, 'backups', 'vimchallenge-20261129T081700Z.db'), 'x');
    const stale = run({ VC_NOW: at('2026-11-29T12:20:00Z') });
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain('4h old');
    const nokeys = run({ VC_NOW: at('2026-11-29T08:20:00Z'), OFFSITE_RECIPIENTS: join(dir, 'none') });
    expect(nokeys.status).toBe(1);
    expect(nokeys.stderr).toContain('no age public keys');
    expect(existsSync(join(dir, 'state', 'last-success'))).toBe(false);
  });

  it('keeps every copy for two days, then the last of each day and of each month', () => {
    const { dir, run } = setup();
    writeFileSync(join(dir, 'backups', 'vimchallenge-20261129T121700Z.db'), 'x');
    const db = join(dir, 'target', 'db');
    const config = join(dir, 'target', 'config');
    mkdirSync(db);
    mkdirSync(config);
    const there = [
      '20261129T111700Z', // an hour old
      '20261127T131700Z', // 47 hours old
      '20261127T111700Z', // 49 hours old, not the last of its day
      '20261126T231700Z', // the last of its day
      '20261126T051700Z-release',
      '20261110T231700Z', // past 14 days; November already has a newer copy
      '20261031T231700Z', // the last of October
      '20261031T101700Z',
      '20260930T231700Z', // the last of September: the third month
      '20260831T231700Z', // a fourth month
    ];
    for (const n of there) {
      writeFileSync(join(db, `vimchallenge-${n}.db.age`), '');
      writeFileSync(join(db, `vimchallenge-${n}.db.sha256`), '');
    }
    writeFileSync(join(db, 'notes.txt'), 'kept');
    for (const d of ['20261120', '20261101', '20261015', '20260915', '20260815']) writeFileSync(join(config, `config-${d}.tar.gz.age`), '');

    const result = run({ VC_NOW: at('2026-11-29T12:20:00Z'), OFFSITE_KEEP_DAYS: '14', OFFSITE_KEEP_MONTHS: '3' });
    expect(result.status, result.stderr).toBe(0);
    const kept = ['20261129T121700Z', '20261129T111700Z', '20261127T131700Z', '20261126T231700Z', '20261031T231700Z', '20260930T231700Z'];
    expect(readdirSync(db).sort()).toEqual(
      ['notes.txt', ...kept.flatMap((n) => [`vimchallenge-${n}.db.age`, `vimchallenge-${n}.db.sha256`])].sort(),
    );
    expect(readdirSync(config).sort()).toEqual(['20260915', '20261015', '20261120', '20261129'].map((d) => `config-${d}.tar.gz.age`));
  });

  it('keeps nothing past 14 days unless told to, as the privacy page says', () => {
    const { dir, run } = setup();
    writeFileSync(join(dir, 'backups', 'vimchallenge-20261129T121700Z.db'), 'x');
    const db = join(dir, 'target', 'db');
    const config = join(dir, 'target', 'config');
    mkdirSync(db);
    mkdirSync(config);
    for (const n of ['20261116T231700Z', '20261115T111700Z', '20261031T231700Z']) {
      writeFileSync(join(db, `vimchallenge-${n}.db.age`), '');
      writeFileSync(join(db, `vimchallenge-${n}.db.sha256`), '');
    }
    for (const d of ['20261116', '20261115', '20261031']) writeFileSync(join(config, `config-${d}.tar.gz.age`), '');

    const result = run({ VC_NOW: at('2026-11-29T12:20:00Z') });
    expect(result.status, result.stderr).toBe(0);
    expect(readdirSync(db).filter((n) => n.endsWith('.age')).sort()).toEqual(['20261116T231700Z', '20261129T121700Z'].map((n) => `vimchallenge-${n}.db.age`));
    expect(readdirSync(config).sort()).toEqual(['20261116', '20261129'].map((d) => `config-${d}.tar.gz.age`));
  });

  it('works over ssh', () => {
    const { dir, run } = setup();
    writeFileSync(join(dir, 'backups', 'vimchallenge-20261129T121700Z.db'), 'over ssh');
    // Stands in for ssh: drops the options and the host, runs the command here.
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'ssh'),
      '#!/usr/bin/env bash\nwhile [ $# -gt 0 ]; do case $1 in -i|-p|-o|-l) shift 2;; -*) shift;; *) break;; esac; done\n' +
        `echo "$1" >> ${join(dir, 'hosts')}\nshift\ncd ${join(dir, 'home')} && exec bash -c "$*"\n`,
    );
    chmodSync(join(bin, 'ssh'), 0o755);
    mkdirSync(join(dir, 'home'));

    const result = run({ VC_NOW: at('2026-11-29T12:20:00Z'), OFFSITE_TARGET: 'backup@offsite.example:vimchallenge', PATH: `${bin}:${process.env.PATH}` });
    expect(result.status, result.stderr).toBe(0);
    expect(decrypt(dir, join(dir, 'home', 'vimchallenge', 'db', 'vimchallenge-20261129T121700Z.db.age')).toString()).toBe('over ssh');
    expect(readFileSync(join(dir, 'hosts'), 'utf8')).toMatch(/offsite\.example/);
  });
});
