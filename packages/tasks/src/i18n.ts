/**
 * Lessons and tasks in other languages. Only words are translated: a task's title, the prompt of
 * each text and the labels of its steps; a lesson's section, title, summary, paragraphs and what
 * each key does. The texts in the editor, the keys, the goals and the versions stay the same in
 * every language, so the judge, the daily challenge and the rooms are the same for everyone.
 *
 * A translation is in `i18n/{lang}.json`. Each entry keeps `source`, a hash of the English it was
 * made from: when the English changes, the entry is stale and the English is shown until it is
 * translated again (`npm run i18n -- status` lists them).
 */
import type { Expected, StepGoal } from '@vimchallenge/engine';
import type { BankTask } from './index.ts';
import type { Lesson } from './lessons.ts';
import de from '../i18n/de.json' with { type: 'json' };
import es from '../i18n/es.json' with { type: 'json' };
import fr from '../i18n/fr.json' with { type: 'json' };
import it from '../i18n/it.json' with { type: 'json' };
import pl from '../i18n/pl.json' with { type: 'json' };
import pt from '../i18n/pt.json' with { type: 'json' };

export interface TaskTranslation {
  source: string;
  title: string;
  /** The prompt of each text, in order (text 1 is the task as published). */
  prompts: string[];
  /** The labels of each text's steps, in order; empty for a text without steps. */
  steps: string[][];
}

export interface LessonTranslation {
  source: string;
  section: string;
  title: string;
  summary: string;
  body: string[];
  /** What each key does, in the order of the lesson's keys. */
  does: string[];
}

export interface ContentTranslation {
  tasks: Record<string, TaskTranslation>;
  lessons: Record<string, LessonTranslation>;
}

/** The English words of a task, in the shape of a translation (without `source`). */
export function taskTexts(task: BankTask): Omit<TaskTranslation, 'source'> {
  const texts = [task, ...(task.variants ?? [])];
  return {
    title: task.title,
    prompts: texts.map((t) => t.prompt),
    steps: texts.map((t) => t.expected.steps?.map((s) => s.label) ?? []),
  };
}

/** The English words of a lesson, in the shape of a translation (without `source`). */
export function lessonTexts(lesson: Lesson): Omit<LessonTranslation, 'source'> {
  return { section: lesson.section, title: lesson.title, summary: lesson.summary, body: lesson.body, does: lesson.keys.map((k) => k.does) };
}

/** A short hash of English words (FNV-1a, 32 bits, hex): enough to notice that they changed. */
export function sourceHash(texts: object): string {
  let h = 0x811c9dc5;
  for (const ch of JSON.stringify(texts)) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

const memo = new WeakMap<object, string>();
const hashOf = (key: object, texts: () => object) => {
  let h = memo.get(key);
  if (h === undefined) memo.set(key, (h = sourceHash(texts())));
  return h;
};

/** The source hash a task's translation must carry to be used. */
export const taskSource = (task: BankTask) => hashOf(task, () => taskTexts(task));
export const lessonSource = (lesson: Lesson) => hashOf(lesson, () => lessonTexts(lesson));

/** A translation that is still current for this task, or undefined. */
export function currentTask(task: BankTask, tr: TaskTranslation | undefined): TaskTranslation | undefined {
  return tr && tr.source === taskSource(task) ? tr : undefined;
}

export function currentLesson(lesson: Lesson, tr: LessonTranslation | undefined): LessonTranslation | undefined {
  return tr && tr.source === lessonSource(lesson) ? tr : undefined;
}

/** Steps with their labels translated, where the translation has them. */
function localSteps(expected: Expected, labels: string[] | undefined): Expected {
  if (!expected.steps || !labels) return expected;
  return { ...expected, steps: expected.steps.map((s: StepGoal, i) => (labels[i] ? { ...s, label: labels[i] } : s)) };
}

/**
 * A task as shown on its text `n` (`onText`, or a room's or the daily challenge's view of it)
 * with its words translated. Anything the translation lacks stays English.
 */
export function localizeTask<T extends { title: string; prompt: string; expected: Expected }>(view: T, n: number, tr: TaskTranslation | undefined): T {
  if (!tr) return view;
  return {
    ...view,
    title: tr.title || view.title,
    prompt: tr.prompts[n - 1] || view.prompt,
    expected: localSteps(view.expected, tr.steps[n - 1]),
  };
}

export function localizeLesson(lesson: Lesson, tr: LessonTranslation | undefined): Lesson {
  if (!tr) return lesson;
  return {
    ...lesson,
    section: tr.section || lesson.section,
    title: tr.title || lesson.title,
    summary: tr.summary || lesson.summary,
    body: lesson.body.map((p, i) => tr.body[i] || p),
    keys: lesson.keys.map((k, i) => ({ ...k, does: tr.does[i] || k.does })),
  };
}

/**
 * The translations shipped with the bank, by language. A language joins by a file in `i18n/`
 * imported here.
 */
export const TRANSLATIONS: Readonly<Record<string, ContentTranslation>> = { pl, de, fr, es, it, pt };

/** Vim notation in backticks, which a translation keeps exactly (sorted, for comparing). */
const code = (text: string) => [...text.matchAll(/`[^`]*`/g)].map((m) => m[0]).sort();
const sameCode = (a: string, b: string) => JSON.stringify(code(a)) === JSON.stringify(code(b));

/**
 * What is wrong with a translation file: entries for tasks or lessons that do not exist, texts and
 * steps that do not line up with the English, and Vim notation that was changed, dropped or
 * added. Stale entries are not errors (see `translationStatus`).
 */
export function validateTranslation(file: ContentTranslation, bank: readonly BankTask[], lessons: readonly Lesson[]): string[] {
  const out: string[] = [];
  for (const [id, tr] of Object.entries(file.tasks)) {
    const task = bank.find((t) => t.id === id);
    if (!task) {
      out.push(`task ${id}: no such task`);
      continue;
    }
    const en = taskTexts(task);
    const at = (what: string) => `task ${id}: ${what}`;
    if (!sameCode(en.title, tr.title)) out.push(at(`title changes Vim notation: ${tr.title}`));
    if (tr.prompts.length !== en.prompts.length) out.push(at(`${tr.prompts.length} prompts for ${en.prompts.length} texts`));
    if (tr.steps.length !== en.steps.length) out.push(at(`steps for ${tr.steps.length} texts, not ${en.steps.length}`));
    en.prompts.forEach((p, i) => {
      if (tr.prompts[i] !== undefined && !sameCode(p, tr.prompts[i]!)) out.push(at(`text ${i + 1} changes Vim notation: ${tr.prompts[i]}`));
    });
    en.steps.forEach((labels, i) => {
      const local = tr.steps[i] ?? [];
      if (local.length !== labels.length) out.push(at(`text ${i + 1} has ${local.length} step labels, not ${labels.length}`));
      labels.forEach((l, j) => {
        if (local[j] !== undefined && !sameCode(l, local[j]!)) out.push(at(`text ${i + 1} step ${j + 1} changes Vim notation: ${local[j]}`));
      });
    });
  }
  for (const [id, tr] of Object.entries(file.lessons)) {
    const lesson = lessons.find((l) => l.id === id);
    if (!lesson) {
      out.push(`lesson ${id}: no such lesson`);
      continue;
    }
    const en = lessonTexts(lesson);
    const at = (what: string) => `lesson ${id}: ${what}`;
    for (const key of ['section', 'title', 'summary'] as const) if (!sameCode(en[key], tr[key])) out.push(at(`${key} changes Vim notation: ${tr[key]}`));
    if (tr.body.length !== en.body.length) out.push(at(`${tr.body.length} paragraphs, not ${en.body.length}`));
    if (tr.does.length !== en.does.length) out.push(at(`${tr.does.length} key descriptions, not ${en.does.length}`));
    en.body.forEach((p, i) => {
      if (tr.body[i] !== undefined && !sameCode(p, tr.body[i]!)) out.push(at(`paragraph ${i + 1} changes Vim notation: ${tr.body[i]}`));
    });
    en.does.forEach((d, i) => {
      if (tr.does[i] !== undefined && !sameCode(d, tr.does[i]!)) out.push(at(`key ${lesson.keys[i]!.keys} changes Vim notation: ${tr.does[i]}`));
    });
  }
  return out;
}

export interface TranslationStatus {
  /** Translated from the English as it is now. */
  current: string[];
  /** Translated from English that has changed since: shown in English until updated. */
  stale: string[];
  /** Not translated. */
  missing: string[];
}

/** Which tasks and lessons a translation covers, and which of them need it again. */
export function translationStatus(
  file: ContentTranslation | undefined,
  bank: readonly BankTask[],
  lessons: readonly Lesson[],
): { tasks: TranslationStatus; lessons: TranslationStatus } {
  const sort = <T extends { id: string }>(items: readonly T[], entry: (id: string) => { source: string } | undefined, source: (item: T) => string) => {
    const status: TranslationStatus = { current: [], stale: [], missing: [] };
    for (const item of items) {
      const tr = entry(item.id);
      status[!tr ? 'missing' : tr.source === source(item) ? 'current' : 'stale'].push(item.id);
    }
    return status;
  };
  return {
    tasks: sort(bank, (id) => file?.tasks[id], taskSource),
    lessons: sort(lessons, (id) => file?.lessons[id], lessonSource),
  };
}
