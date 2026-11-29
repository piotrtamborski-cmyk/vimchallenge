/**
 * Lessons and tasks in the page's language (`TRANSLATIONS` in @vimchallenge/tasks): the words
 * only, never the texts in the editor or the goals. What is not translated, or was translated
 * from English that has changed since, stays English.
 */
import type { DailyView } from '@vimchallenge/daily';
import type { RoomView, TaskView } from '@vimchallenge/rooms';
import {
  currentLesson,
  currentTask,
  lessonById,
  lessonSource,
  lessonTexts,
  localizeLesson,
  localizeTask,
  taskById,
  taskSource,
  taskTexts,
  TRANSLATIONS,
  type BankTask,
  type Lesson,
  type LessonTranslation,
  type TaskTranslation,
} from '@vimchallenge/tasks';
import { pseudo } from './format.ts';
import { PSEUDO_LANG } from './locales.ts';

export interface Content {
  /** A task on its text `n`, or a room's or the daily challenge's view of it, in the language. */
  task<T extends { title: string; prompt: string; expected: BankTask['expected'] }>(task: T & { id: string }, n: number): T;
  taskTitle(id: string, fallback?: string): string;
  lesson(lesson: Lesson): Lesson;
  lessonTitle(id: string): string;
}

/** The pseudo language's translation of a task or a lesson: the English, accented and stretched. */
const pseudoTask = (task: BankTask): TaskTranslation => {
  const t = taskTexts(task);
  return { source: taskSource(task), title: pseudo(t.title), prompts: t.prompts.map(pseudo), steps: t.steps.map((s) => s.map(pseudo)) };
};
const pseudoLesson = (lesson: Lesson): LessonTranslation => {
  const l = lessonTexts(lesson);
  return {
    source: lessonSource(lesson),
    section: pseudo(l.section),
    title: pseudo(l.title),
    summary: pseudo(l.summary),
    body: l.body.map(pseudo),
    does: l.does.map(pseudo),
  };
};

export function contentFor(lang: string): Content {
  const file = TRANSLATIONS[lang];
  const taskTr = (task: BankTask) => (lang === PSEUDO_LANG ? pseudoTask(task) : currentTask(task, file?.tasks[task.id]));
  const lessonTr = (lesson: Lesson) => (lang === PSEUDO_LANG ? pseudoLesson(lesson) : currentLesson(lesson, file?.lessons[lesson.id]));
  const content: Content = {
    task(view, n) {
      const base = taskById(view.id);
      return base ? localizeTask(view, n, taskTr(base)) : view;
    },
    taskTitle(id, fallback) {
      const base = taskById(id);
      return base ? (taskTr(base)?.title ?? base.title) : (fallback ?? id);
    },
    lesson: (lesson) => localizeLesson(lesson, lessonTr(lesson)),
    lessonTitle(id) {
      const lesson = lessonById(id);
      return lesson ? content.lesson(lesson).title : id;
    },
  };
  return content;
}

/** A task as a room or the daily challenge sends it. */
const localTaskView = (c: Content, task: TaskView): TaskView => c.task(task, task.text);

/** A room as a player sees it, in their language. */
export function localRoom(c: Content, view: RoomView): RoomView {
  const match = view.match;
  if (!match) return view;
  return {
    ...view,
    match: {
      ...match,
      round: match.round && { ...match.round, task: match.round.task && localTaskView(c, match.round.task) },
      past: match.past.map((r) => ({ ...r, title: c.taskTitle(r.taskId, r.title) })),
    },
  };
}

/** The daily challenge as a player sees it, in their language. */
export function localDaily(c: Content, view: DailyView): DailyView {
  const run = view.you?.run;
  if (!run) return view;
  return {
    ...view,
    you: {
      ...view.you!,
      run: {
        ...run,
        tasks: run.tasks.map((t) => (t.taskId ? { ...t, title: c.taskTitle(t.taskId, t.title) } : t)),
        current: run.current && { ...run.current, task: localTaskView(c, run.current.task) },
      },
    },
  };
}
