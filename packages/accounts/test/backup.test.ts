import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { backup } from '../src/backup.ts';
import { Accounts, openDatabase } from '../src/index.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('backup', () => {
  it('copies the database while it is open, and prunes old copies', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vc-backup-'));
    dirs.push(dir);
    const path = join(dir, 'app.db');
    const accounts = new Accounts(openDatabase(path));
    const user = accounts.signIn({ provider: 'github', subject: '1', login: 'ada' });
    if (!user.ok) throw new Error('sign-in failed');

    const old = join(dir, 'copies', 'vimchallenge-20200101T000000Z.db');
    backup(path, join(dir, 'copies'), 14, new Date('2020-01-01T00:00:00Z'));
    utimesSync(old, new Date('2020-01-01'), new Date('2020-01-01'));
    writeFileSync(join(dir, 'copies', 'notes.txt'), 'kept');

    const copy = backup(path, join(dir, 'copies'));
    expect(readdirSync(join(dir, 'copies')).sort()).toEqual([copy.split('/').at(-1), 'notes.txt'].sort());
    expect(new Accounts(openDatabase(copy)).user(user.user.id)?.name).toBe('ada');
  });

  it('keeps every copy for two days, then the last of each day, and release copies for all the days', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vc-backup-'));
    dirs.push(dir);
    const path = join(dir, 'app.db');
    openDatabase(path).close();
    const copies = join(dir, 'copies');
    backup(path, copies, 14, new Date('2026-11-01T00:00:00Z'));
    const names = [
      '20261129T111700Z', // an hour old
      '20261127T131700Z', // 47 hours old
      '20261127T111700Z', // 49 hours old, the last of its day past the two days
      '20261127T101700Z',
      '20261126T001700Z',
      '20261126T231700Z', // the last of its day
      '20261126T051700Z-release',
      '20261115T231700Z', // 14 days and 11 hours old: the last of its day
      '20261115T101700Z', // past the 14 days
      '20261115T101700Z-release',
    ];
    for (const n of names) writeFileSync(join(copies, `vimchallenge-${n}.db`), '');
    writeFileSync(join(copies, 'notes.txt'), 'kept');

    const copy = backup(path, copies, 14, new Date('2026-11-29T12:17:00Z'));
    expect(copy.endsWith('vimchallenge-20261129T121700Z.db')).toBe(true);
    expect(readdirSync(copies).sort()).toEqual(
      [
        '20261129T121700Z',
        '20261129T111700Z',
        '20261127T131700Z',
        '20261127T111700Z',
        '20261126T231700Z',
        '20261126T051700Z-release',
        '20261115T231700Z',
      ]
        .map((n) => `vimchallenge-${n}.db`)
        .concat('notes.txt')
        .sort(),
    );

    const release = backup(path, copies, 14, new Date('2026-11-29T12:20:00Z'), true);
    expect(release.endsWith('vimchallenge-20261129T122000Z-release.db')).toBe(true);
    expect(readdirSync(copies)).toContain('vimchallenge-20261129T121700Z.db');
  });
});

describe('backup script', () => {
  it('runs when started through a symlink, as the timer starts it through ~/current', async () => {
    const { execFileSync } = await import('node:child_process');
    const { symlinkSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const dir = mkdtempSync(join(tmpdir(), 'vc-backup-'));
    dirs.push(dir);
    const path = join(dir, 'app.db');
    openDatabase(path).close();
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    symlinkSync(root, join(dir, 'current'));
    const out = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(dir, 'current/packages/accounts/src/backup.ts'), path, join(dir, 'copies')], {
      encoding: 'utf8',
    });
    expect(out).toMatch(/^backup .*vimchallenge-\d{8}T\d{6}Z\.db\n$/);
    expect(readdirSync(join(dir, 'copies'))).toHaveLength(1);
    const script = [join(dir, 'current/packages/accounts/src/backup.ts'), path, join(dir, 'copies'), '14', '--release'];
    const release = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', ...script], { encoding: 'utf8' });
    expect(release).toMatch(/^backup .*vimchallenge-\d{8}T\d{6}Z-release\.db\n$/);
  });
});
