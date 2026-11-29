import { describe, expect, it } from 'vitest';
import {
  lessonById,
  lessons,
  lessonSource,
  lessonTexts,
  localizeLesson,
  localizeTask,
  onText,
  taskById,
  tasks,
  taskSource,
  taskTexts,
  TRANSLATIONS,
  translationStatus,
  validateTranslation,
  type ContentTranslation,
} from '../src/index.ts';

const task = taskById('undo-a-change')!;
const lesson = lessonById('modes-and-typing')!;

/** A translation of one task and one lesson, made from the English as it is now. */
function sample(): ContentTranslation {
  const t = taskTexts(task);
  const l = lessonTexts(lesson);
  return {
    tasks: {
      [task.id]: {
        source: taskSource(task),
        title: 'Cofnij zmianę',
        prompts: t.prompts.map((p) => `PL ${p}`),
        steps: t.steps.map((s) => s.map((label) => `PL ${label}`)),
      },
    },
    lessons: {
      [lesson.id]: { source: lessonSource(lesson), ...l, title: 'Tryby i pisanie', body: l.body.map((p) => `PL ${p}`), does: l.does.map((d) => `PL ${d}`) },
    },
  };
}

describe('translations shipped with the bank', () => {
  it.each(Object.entries(TRANSLATIONS))('%s lines up with the English and keeps Vim notation', (_, file) => {
    expect(validateTranslation(file, tasks, lessons)).toEqual([]);
  });

  it('reports stale entries without failing', () => {
    for (const [lang, file] of Object.entries(TRANSLATIONS)) {
      const s = translationStatus(file, tasks, lessons);
      const stale = [...s.tasks.stale, ...s.lessons.stale];
      if (stale.length) console.warn(`${lang}: stale, shown in English until translated again: ${stale.join(', ')}`);
    }
  });
});

describe('a translation', () => {
  it('replaces the words of a task on each text, and only the words', () => {
    const tr = sample().tasks[task.id];
    for (const n of [1, 2, 3]) {
      const shown = localizeTask(onText(task, n)!, n, tr);
      const english = onText(task, n)!;
      expect(shown.title).toBe('Cofnij zmianę');
      expect(shown.prompt).toBe(`PL ${english.prompt}`);
      expect(shown.expected.steps!.map((s) => s.label)).toEqual(english.expected.steps!.map((s) => `PL ${s.label}`));
      // Everything the judge uses is the same.
      expect({ ...shown, title: '', prompt: '', expected: { ...shown.expected, steps: shown.expected.steps!.map((s) => ({ ...s, label: '' })) } }).toEqual({
        ...english,
        title: '',
        prompt: '',
        expected: { ...english.expected, steps: english.expected.steps!.map((s) => ({ ...s, label: '' })) },
      });
    }
  });

  it('replaces the words of a lesson, keeping its keys, tasks and order', () => {
    const shown = localizeLesson(lesson, sample().lessons[lesson.id]);
    expect(shown.title).toBe('Tryby i pisanie');
    expect(shown.body).toEqual(lesson.body.map((p) => `PL ${p}`));
    expect(shown.keys.map((k) => k.keys)).toEqual(lesson.keys.map((k) => k.keys));
    expect(shown.tasks).toEqual(lesson.tasks);
  });

  it('falls back to the English for what it lacks', () => {
    const tr = { ...sample().tasks[task.id]!, prompts: ['', 'PL two'], steps: [] };
    expect(localizeTask(onText(task, 1)!, 1, tr).prompt).toBe(task.prompt);
    expect(localizeTask(onText(task, 2)!, 2, tr).prompt).toBe('PL two');
    expect(localizeTask(onText(task, 3)!, 3, tr).expected).toEqual(onText(task, 3)!.expected);
  });

  it('counts as stale once the English changes', () => {
    const file = sample();
    expect(translationStatus(file, tasks, lessons).tasks.current).toEqual([task.id]);
    const changed = { ...task, prompt: `${task.prompt} Now.` };
    const status = translationStatus(file, [changed], lessons);
    expect(status.tasks.stale).toEqual([task.id]);
    expect(translationStatus(file, tasks, lessons).lessons).toMatchObject({ current: [lesson.id], stale: [] });
  });

  it('may not touch Vim notation or the shape of a task or lesson', () => {
    const file = sample();
    const t = file.tasks[task.id]!;
    const broken: ContentTranslation = {
      tasks: {
        [task.id]: { ...t, prompts: [t.prompts[0]!.replace('`!`', '`?`'), t.prompts[1]!], steps: [t.steps[0]!.slice(1), t.steps[1]!, t.steps[2]!] },
        'no-such-task': t,
      },
      lessons: { [lesson.id]: { ...file.lessons[lesson.id]!, body: file.lessons[lesson.id]!.body.map((p) => p.replaceAll('`', '')) } },
    };
    const errors = validateTranslation(broken, tasks, lessons);
    expect(errors).toContain('task no-such-task: no such task');
    expect(errors).toContain('task undo-a-change: 2 prompts for 3 texts');
    expect(errors.some((e) => e.startsWith('task undo-a-change: text 1 changes Vim notation'))).toBe(true);
    expect(errors).toContain('task undo-a-change: text 1 has 1 step labels, not 2');
    expect(errors.some((e) => e.startsWith('lesson modes-and-typing: paragraph 1 changes Vim notation'))).toBe(true);
    expect(validateTranslation(file, tasks, lessons)).toEqual([]);
  });
});
