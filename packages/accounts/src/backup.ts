/**
 * A consistent copy of the accounts database, made while the app runs:
 *
 *   node packages/accounts/src/backup.ts <database> <directory> [days to keep, default 14] [--release]
 *
 * Writes `<directory>/vimchallenge-<UTC time>.db`, checks the copy with `PRAGMA integrity_check`,
 * and thins out the older copies: every copy stays for two days, then the last copy of each UTC day,
 * and none past the days to keep. With `--release` the copy is `vimchallenge-<UTC time>-release.db`,
 * made by release.sh just before it switches releases; those stay for all the days to keep, as they
 * hold the database the previous release can read. Exits with 1 when the copy fails.
 */
import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './main.ts';

const sqlite = process.getBuiltinModule('node:sqlite');

/** How long every copy stays; after that only the last copy of each UTC day. */
const EVERY_COPY_HOURS = 48;
const COPY = /^vimchallenge-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z(-release)?\.db$/;

export function backup(database: string, directory: string, keepDays = 14, now = new Date(), release = false): string {
  mkdirSync(directory, { recursive: true, mode: 0o750 });
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const target = join(directory, `vimchallenge-${stamp}${release ? '-release' : ''}.db`);
  const partial = `${target}.partial`;
  rmSync(partial, { force: true });

  const source = new sqlite.DatabaseSync(database, { readOnly: true });
  try {
    source.prepare('VACUUM INTO ?').run(partial);
  } finally {
    source.close();
  }
  const copy = new sqlite.DatabaseSync(partial, { readOnly: true });
  try {
    const check = copy.prepare('PRAGMA integrity_check').all();
    if (check.length !== 1 || check[0]!.integrity_check !== 'ok') throw new Error(`the copy is damaged: ${JSON.stringify(check)}`);
  } finally {
    copy.close();
  }
  // The copy holds email addresses: readable by the service user only.
  chmodSync(partial, 0o600);
  renameSync(partial, target);

  prune(directory, target, keepDays, now);
  return target;
}

function prune(directory: string, target: string, keepDays: number, now: Date) {
  const cutoff = now.getTime() - keepDays * 86_400_000;
  const everyCopy = now.getTime() - EVERY_COPY_HOURS * 3_600_000;
  // Copies past the two days, and the newest of them on each day: the one that stays.
  const older: { name: string; day: string }[] = [];
  const lastOfDay = new Map<string, string>();
  for (const name of readdirSync(directory)) {
    const m = COPY.exec(name);
    if (!m || join(directory, name) === target) continue;
    const [, y, mo, d, h, mi, se, release] = m;
    const at = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(se));
    if (at < cutoff) rmSync(join(directory, name));
    else if (!release && at < everyCopy) {
      const day = `${y}${mo}${d}`;
      older.push({ name, day });
      if (name > (lastOfDay.get(day) ?? '')) lastOfDay.set(day, name);
    }
  }
  for (const { name, day } of older) if (lastOfDay.get(day) !== name) rmSync(join(directory, name));
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const [database, directory, days] = args.filter((a) => a !== '--release');
  if (!database || !directory) {
    console.error('usage: node backup.ts <database> <directory> [days to keep] [--release]');
    process.exit(2);
  }
  try {
    console.log(`backup ${backup(database, directory, days ? Number(days) : undefined, new Date(), args.includes('--release'))}`);
  } catch (err) {
    console.error(`backup failed: ${(err as Error).message}`);
    process.exit(1);
  }
}
