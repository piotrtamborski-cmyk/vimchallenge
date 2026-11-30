'use client';

/**
 * What a touch-only device sees instead of the editor (see keyboard.ts): why Vim needs a keyboard,
 * and a way to send the page to a computer. There is no "show the editor anyway": with an on-screen
 * keyboard it cannot be played. A key from a real keyboard brings the editor back.
 */
import { useEffect, useId, useState } from 'react';
import { useI18n } from './I18n';

export function NeedsKeyboard({ reason, compact = false }: { reason: 'task' | 'daily' | 'room'; compact?: boolean }) {
  const i = useI18n();
  const k = i.m.editor.needsKeyboard;
  const [copied, setCopied] = useState(false);
  const titleId = useId();
  // Rendered only in the browser (the server always assumes a keyboard), so `navigator` is there.
  // Sharing and the clipboard exist only on HTTPS and localhost: elsewhere the address is shown.
  const canShare = typeof navigator.share === 'function';
  const canCopy = !!navigator.clipboard;
  // Read after the commit: during a client-side navigation the render comes before the address
  // changes, so `location` would still be the page before.
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (location.href !== url) setUrl(location.href);
  });

  const send = () => {
    const url = location.href;
    if (canShare) void navigator.share({ url, title: document.title }).catch(() => {});
    else void navigator.clipboard.writeText(url).then(() => setCopied(true), () => {});
  };

  const press = <p className="text-sm text-muted">{k.pressKey}</p>;

  if (compact)
    return (
      <div className="space-y-1">
        <p>{k[reason]}</p>
        {press}
      </div>
    );

  return (
    <section aria-labelledby={titleId} className="space-y-3 rounded border border-line bg-panel p-4">
      <h2 id={titleId} className="text-lg font-semibold">
        {k.title}
      </h2>
      <p>{k[reason]}</p>
      {canShare || canCopy ? (
        <button type="button" onClick={send} className="rounded bg-accent px-4 py-2 font-semibold text-accent-ink">
          {canShare ? k.share : copied ? k.copied : k.copy}
        </button>
      ) : (
        <p className="text-sm">
          {k.address} <code className="select-all break-all rounded bg-line/50 px-1.5 py-0.5 font-mono">{url}</code>
        </p>
      )}
      {press}
    </section>
  );
}
