/**
 * Translations of lessons and tasks, for the people who make them:
 *
 *   npm run i18n -- status [lang…]   how much of each language is translated, and what is stale
 *   npm run i18n -- todo <lang>      what still needs translating, as JSON: the English words with
 *                                    the `source` to keep, and the texts and keys they talk about
 *
 * A translation is `i18n/{lang}.json` with `{ "tasks": {…}, "lessons": {…} }` (see i18n.ts).
 */
import {
  lessons,
  lessonSource,
  lessonTexts,
  taskSource,
  taskTexts,
  tasks,
  TRANSLATIONS,
  translationStatus,
  validateTranslation,
} from './index.ts';

const [command, ...args] = process.argv.slice(2);

function status(langs: string[]) {
  if (!langs.length) console.log('No translations yet: add i18n/{lang}.json and import it in src/i18n.ts.');
  for (const lang of langs) {
    const file = TRANSLATIONS[lang];
    const s = translationStatus(file, tasks, lessons);
    const line = (what: string, x: typeof s.tasks, total: number) =>
      `  ${what}: ${x.current.length}/${total} current` +
      (x.stale.length ? `, ${x.stale.length} stale (${x.stale.join(', ')})` : '') +
      (x.missing.length ? `, ${x.missing.length} missing` : '');
    console.log(`${lang}:`);
    console.log(line('lessons', s.lessons, lessons.length));
    console.log(line('tasks', s.tasks, tasks.length));
    const errors = file ? validateTranslation(file, tasks, lessons) : [];
    for (const e of errors) console.log(`  error: ${e}`);
  }
}

function todo(lang: string) {
  const s = translationStatus(TRANSLATIONS[lang], tasks, lessons);
  const wanted = (x: typeof s.tasks) => new Set([...x.stale, ...x.missing]);
  const lessonIds = wanted(s.lessons);
  const taskIds = wanted(s.tasks);
  const out = {
    lessons: Object.fromEntries(
      lessons
        .filter((l) => lessonIds.has(l.id))
        .map((l) => [l.id, { source: lessonSource(l), ...lessonTexts(l), context: { keys: l.keys.map((k) => k.keys) } }]),
    ),
    tasks: Object.fromEntries(
      tasks
        .filter((t) => taskIds.has(t.id))
        .map((t) => [
          t.id,
          {
            source: taskSource(t),
            ...taskTexts(t),
            // What the prompts talk about: the text in the editor, before and after, and one solution.
            context: [t, ...(t.variants ?? [])].map((v) => ({ before: v.initial.lines, after: v.expected.lines, keys: v.keys })),
          },
        ]),
    ),
  };
  console.log(JSON.stringify(out, null, 2));
}

if (command === 'status') status(args.length ? args : Object.keys(TRANSLATIONS));
else if (command === 'todo' && args[0]) todo(args[0]);
else {
  console.error('usage: npm run i18n -- status [lang…] | todo <lang>');
  process.exit(2);
}
