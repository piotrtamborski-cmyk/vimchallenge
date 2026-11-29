import { lessonById, nextLesson } from '@vimchallenge/tasks';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CodeText, Prompt } from '@/components/Prompt';
import { linkList } from '@/lib/i18n/links';
import { i18nFor } from '@/lib/i18n/server';

type Props = { params: Promise<{ lang: string; id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { lang, id } = await params;
  const i = i18nFor(lang);
  const found = lessonById(id);
  const lesson = found && i.content.lesson(found);
  return { title: lesson?.title ?? i.m.lesson.notFound, description: lesson?.summary.replaceAll('`', '') };
}

export default async function LessonPage({ params }: Props) {
  const { lang, id } = await params;
  const i = i18nFor(lang);
  const { m, href, content } = i;
  const found = lessonById(id);
  if (!found) notFound();
  const lesson = content.lesson(found);
  const next = nextLesson(lesson.id);
  const first = lesson.tasks[0]!;
  return (
    <article className="max-w-3xl space-y-8">
      <header className="space-y-2">
        <p className="text-sm text-muted">
          <Link href={href('/lessons')} className="underline">
            {m.lessons.title}
          </Link>{' '}
          · {lesson.section}
        </p>
        <h1 className="text-2xl font-semibold">{lesson.title}</h1>
        <p className="text-lg text-muted">
          <CodeText text={lesson.summary} />
        </p>
        {lesson.requires.length > 0 && (
          <p className="text-sm text-muted">
            {i.rich(m.lesson.buildsOn, {
              lessons: linkList(
                i,
                lesson.requires.map((r) => ({ href: href(`/lessons/${r}`), title: content.lessonTitle(r) })),
              ),
            })}
          </p>
        )}
      </header>

      <div className="space-y-4 text-lg leading-relaxed">
        {lesson.body.map((p) => (
          <Prompt key={p} text={p} />
        ))}
      </div>

      <section aria-labelledby="keys" className="space-y-3">
        <h2 id="keys" className="text-lg font-semibold">
          {m.lesson.keys}
        </h2>
        <table className="w-full border-collapse text-left">
          <tbody>
            {lesson.keys.map((k) => (
              <tr key={k.keys} className="border-t border-line">
                <th scope="row" className="w-40 py-2 pr-4 align-top font-normal">
                  <kbd className="rounded bg-line/50 px-1.5 py-0.5 font-mono">{k.keys}</kbd>
                </th>
                <td className="py-2">
                  <CodeText text={k.does} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section aria-labelledby="practice" className="space-y-3">
        <h2 id="practice" className="text-lg font-semibold">
          {m.lesson.practice}
        </h2>
        <ol className="list-inside list-decimal space-y-1">
          {lesson.tasks.map((taskId) => (
            <li key={taskId}>
              <Link href={href(`/lessons/${lesson.id}/${taskId}`)} className="underline">
                {content.taskTitle(taskId)}
              </Link>
            </li>
          ))}
        </ol>
        <p className="flex flex-wrap gap-4 pt-2">
          <Link href={href(`/lessons/${lesson.id}/${first}`)} className="rounded bg-accent px-4 py-2 font-semibold text-accent-ink">
            {m.lesson.start}
          </Link>
          {next && (
            <Link href={href(`/lessons/${next.id}`)} className="py-2 underline">
              {i.t(m.lesson.next, { title: content.lessonTitle(next.id) })}
            </Link>
          )}
        </p>
      </section>
    </article>
  );
}
