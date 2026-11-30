/**
 * The editor in the browser. Every change to the buffer goes through `Session.feed`, the same
 * function the judge replays, so the key log recorded here reproduces the final state on the
 * server. Everything else that could change the editor behind Vim's back — mouse clicks, drag
 * and drop, native text input, losing focus with the command line open — is either turned into
 * tokens or blocked.
 */
import * as commands from '@codemirror/commands';
import * as language from '@codemirror/language';
import * as state from '@codemirror/state';
import * as view from '@codemirror/view';
import * as vim from '@replit/codemirror-vim';
import { decideKey, textTokens } from './browser-keys.ts';
import { createSession, type EngineModules } from './session.ts';
import type { InitialState, Snapshot, Step } from './types.ts';

const modules: EngineModules = { state, view, commands, language, vim };

/**
 * Why the editor refused input: a key or input it does not support (`name`, e.g. `<F5>` or
 * `insertFromDrop`), a paste where pasting is off or outside Insert mode, or an error of the
 * engine on a key (`detail`, in English: for bug reports).
 */
export type Rejection =
  | { code: 'unsupported'; name: string }
  | { code: 'paste-off' }
  | { code: 'paste-mode' }
  | { code: 'key-error'; key: string; detail: string };

export interface EditorOptions {
  initial: InitialState;
  /** Accept pasted text in Insert mode and on the command line (training). Default true. */
  allowPaste?: boolean;
  autofocus?: boolean;
  /** The editor's name for screen readers, e.g. with the task's title. Default "Vim editor". */
  label?: string;
  /** Id of the element that says what to do (the task's prompt), read after the name. */
  describedBy?: string;
  /** Nonce of the page's Content Security Policy, for the style elements CodeMirror adds. */
  cspNonce?: string;
  /** After every key the engine handled. */
  onKey?: (step: Step) => void;
  /** Alt+Enter: submit in the current mode, e.g. with an active selection. */
  onSubmit?: (trail: readonly Step[]) => void;
  /** Input the editor refused or the engine could not handle; the page says why in its language. */
  onRejected?: (rejection: Rejection) => void;
  /**
   * Keys already typed in this attempt (a reloaded page, a second tab): replayed from the initial
   * state before the editor takes input, and kept at the start of the log. No callbacks run for them.
   */
  replay?: readonly string[];
}

export interface BrowserEditor {
  snapshot(): Snapshot;
  /** Every token fed so far, in order. */
  log(): readonly string[];
  /** The initial state, then the state after every key and what the key did (see `checkGoals`). */
  trail(): readonly Step[];
  focus(): void;
  destroy(): void;
}

let mounted: BrowserEditor | undefined;

export function mountEditor(parent: HTMLElement, options: EditorOptions): BrowserEditor {
  // vim-core state is global: one live editor per page.
  mounted?.destroy();
  const log: string[] = [];
  let feeding = 0;
  const allowPaste = options.allowPaste ?? true;

  // Drop every change to text or cursor that does not come from `feed`.
  const guard = state.EditorState.transactionFilter.of((tr) =>
    feeding || (!tr.docChanged && !tr.selection) ? tr : {},
  );

  const session = createSession(modules, parent, options.initial, {
    extensions: [
      guard,
      view.lineNumbers(),
      view.drawSelection(),
      view.highlightActiveLine(),
      ...(options.cspNonce ? [view.EditorView.cspNonce.of(options.cspNonce)] : []),
      view.EditorView.contentAttributes.of({
        'aria-label': options.label ?? 'Vim editor',
        ...(options.describedBy ? { 'aria-describedby': options.describedBy } : {}),
        spellcheck: 'false',
        autocorrect: 'off',
        autocapitalize: 'off',
      }),
    ],
    wrapFeed(run) {
      feeding++;
      try {
        run();
      } finally {
        feeding--;
      }
    },
  });
  const dom = session.view.dom;

  function feed(token: string) {
    log.push(token);
    try {
      session.feed(token);
    } catch (err) {
      // The judge replays the same token and hits the same error, so the log stays valid.
      options.onRejected?.({ code: 'key-error', key: token, detail: (err as Error).message });
    }
    const trail = session.trail();
    options.onKey?.(trail[trail.length - 1]!);
  }

  const stop = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };

  function onKeydown(e: KeyboardEvent) {
    // Our own events into the command line input (see session.ts) must reach it.
    if (!e.isTrusted) return;
    // IME and dead keys: the text arrives as `beforeinput` or with `compositionend` (handled below).
    if (e.isComposing || e.keyCode === 229 || e.key === 'Dead' || e.key === 'Process' || e.key === 'Unidentified') return;
    if (e.key === 'Enter' && e.altKey && !e.ctrlKey && !e.metaKey) {
      stop(e);
      options.onSubmit?.(session.trail());
      return;
    }
    const decision = decideKey(e);
    if (decision.kind === 'pass') {
      // The browser does its default; Vim must not see the key.
      e.stopPropagation();
      return;
    }
    if (decision.kind === 'token' && decision.token === '<Tab>' && session.idle()) {
      // Esc, Tab leaves the editor (documented, keyboard-only navigation).
      e.stopPropagation();
      return;
    }
    stop(e);
    if (decision.kind === 'unsupported') options.onRejected?.({ code: 'unsupported', name: decision.name });
    else feed(decision.token);
  }

  function onBeforeInput(e: InputEvent) {
    // Composition text cannot be cancelled; the guard drops it and CodeMirror restores the DOM.
    // What the composition commits is fed at its end (onCompositionEnd).
    if (e.inputType === 'insertCompositionText' || e.inputType === 'deleteCompositionText') return;
    stop(e);
    // Safari also commits a composition this way, after compositionend has fed it.
    if (e.inputType === 'insertFromComposition') return;
    if (e.inputType === 'insertText' && e.data && e.data === composed) {
      composed = undefined;
      return;
    }
    if (e.inputType === 'insertText' && e.data) for (const t of textTokens(e.data)) feed(t);
    else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') feed('<CR>');
    else if (e.inputType === 'deleteContentBackward') feed('<BS>');
    else if (e.inputType === 'deleteContentForward') feed('<Del>');
    else options.onRejected?.({ code: 'unsupported', name: e.inputType });
  }

  /**
   * IME, dead keys and phone keyboards compose text: Chromium and Firefox send it as
   * `insertCompositionText`, which cannot be cancelled, and commit it with `compositionend`, which
   * is where it is fed, as if typed. A command line's input already holds the composed text then,
   * so it goes back to its value from before the composition first.
   */
  let composed: string | undefined;
  let promptBefore: string | undefined;
  function onCompositionStart() {
    const input = session.inPrompt() ? dom.querySelector<HTMLInputElement>('.cm-panels input') : null;
    promptBefore = input?.value;
  }
  function onCompositionEnd(e: CompositionEvent) {
    const input = session.inPrompt() ? dom.querySelector<HTMLInputElement>('.cm-panels input') : null;
    if (input && promptBefore !== undefined) input.value = promptBefore;
    promptBefore = undefined;
    if (!e.data) return;
    // A browser that also sends the committed text as insertText right after: fed once.
    composed = e.data;
    setTimeout(() => (composed = undefined));
    for (const t of textTokens(e.data)) feed(t);
  }

  function onPaste(e: ClipboardEvent) {
    stop(e);
    const mode = session.snapshot().mode;
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (!allowPaste) options.onRejected?.({ code: 'paste-off' });
    else if (mode !== 'insert' && mode !== 'replace' && mode !== 'cmdline') options.onRejected?.({ code: 'paste-mode' });
    else for (const t of textTokens(text)) feed(t);
  }

  function focusTarget() {
    const input = dom.querySelector<HTMLInputElement>('.cm-panels input');
    if (input && session.inPrompt()) input.focus();
    else session.view.focus();
  }

  function onPointer(e: Event) {
    // Clicking only focuses: moving the cursor with the mouse is not part of the game.
    stop(e);
    focusTarget();
  }

  function onFocusOut(e: FocusEvent) {
    // The engine itself blurs the command line when Enter or Esc closes it.
    if (feeding) return;
    const next = e.relatedTarget as Node | null;
    if (next && dom.contains(next)) return;
    // The command line closes when it loses focus; record that as the Esc it amounts to.
    if (session.inPrompt()) feed('<Esc>');
  }

  const refuse = (e: Event) => stop(e);
  const listeners: [string, (e: never) => void][] = [
    ['keydown', onKeydown],
    ['beforeinput', onBeforeInput],
    ['compositionstart', onCompositionStart],
    ['compositionend', onCompositionEnd],
    ['paste', onPaste],
    ['cut', refuse],
    ['drop', refuse],
    ['dragstart', refuse],
    ['mousedown', onPointer],
    ['focusout', onFocusOut],
  ];
  for (const [type, fn] of listeners) dom.addEventListener(type, fn as EventListener, true);

  for (const token of options.replay ?? []) {
    log.push(token);
    try {
      session.feed(token);
    } catch {
      // The judge replays the same key and hits the same error.
    }
  }

  if (options.autofocus ?? true) session.view.focus();

  const editor: BrowserEditor = {
    snapshot: () => session.snapshot(),
    log: () => log,
    trail: () => session.trail(),
    focus: focusTarget,
    destroy() {
      for (const [type, fn] of listeners) dom.removeEventListener(type, fn as EventListener, true);
      session.destroy();
      if (mounted === editor) mounted = undefined;
    },
  };
  mounted = editor;
  return editor;
}
