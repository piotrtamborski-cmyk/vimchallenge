'use client';

/**
 * What a touch-only device sees instead of the editor (see keyboard.ts): why Vim needs a keyboard,
 * a way to send the page to a computer, and a way out for a player who has a keyboard after all.
 */
import { useId, useState } from 'react';
import { useI18n } from './I18n';
import { confirmKeyboard } from './keyboard';

export function NeedsKeyboard({ reason, compact = false }: { reason: 'task' | 'daily' | 'room'; compact?: boolean }) {
  const i = useI18n();
  const k = i.m.editor.needsKeyboard;
  const [copied, setCopied] = useState(false);
  const titleId = useId();
  // Rendered only in the browser: the server always assumes a keyboard.
  const canShare = typeof navigator.share === 'function';

  const send = () => {
    const url = location.href;
    if (canShare) void navigator.share({ url, title: document.title }).catch(() => {});
    else void navigator.clipboard?.writeText(url).then(() => setCopied(true));
  };

  const anyway = (
    <p className="text-sm text-muted">
      {i.rich(k.anyway, {
        button: (text) => (
          <button type="button" onClick={confirmKeyboard} className="underline">
            {text}
          </button>
        ),
      })}
    </p>
  );

  if (compact)
    return (
      <div className="space-y-1">
        <p>{k[reason]}</p>
        {anyway}
      </div>
    );

  return (
    <section aria-labelledby={titleId} className="space-y-3 rounded border border-line bg-panel p-4">
      <h2 id={titleId} className="text-lg font-semibold">
        {k.title}
      </h2>
      <p>{k[reason]}</p>
      <button type="button" onClick={send} className="rounded bg-accent px-4 py-2 font-semibold text-accent-ink">
        {canShare ? k.share : copied ? k.copied : k.copy}
      </button>
      {anyway}
    </section>
  );
}
