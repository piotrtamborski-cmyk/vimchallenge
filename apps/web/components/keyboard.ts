'use client';

/**
 * Whether this device has a keyboard to play Vim on. A phone, or a tablet with nothing attached,
 * has only a touch screen: its on-screen keyboard has no Esc and no Ctrl, and it sends text a word
 * at a time. Such a device gets a note instead of the editor (NeedsKeyboard).
 *
 * The guess comes from the pointers: a touch screen and no mouse or touchpad means no keyboard
 * either. It is undone by the first key from a real keyboard (a tablet with one attached but no
 * touchpad), and that is remembered in this browser. There is no button for it: a player who
 * says they have a keyboard while on a phone only gets an editor they cannot use.
 */
import { useSyncExternalStore } from 'react';

// Renamed from vc-keyboard, which a "continue anyway" button could set on a phone.
const STORAGE_KEY = 'vc-hardware-keyboard';
/** Media queries for "some pointer is a finger" and "some pointer is a mouse or a touchpad". */
const COARSE = '(any-pointer: coarse)';
const FINE = '(any-pointer: fine)';

let confirmed: boolean | undefined;
const listeners = new Set<() => void>();

function isConfirmed(): boolean {
  if (confirmed === undefined) {
    try {
      confirmed = localStorage.getItem(STORAGE_KEY) === 'yes';
    } catch {
      confirmed = false;
    }
  }
  return confirmed;
}

/** A real keyboard is attached: show the editor, now and on later pages. */
function confirmKeyboard() {
  if (isConfirmed()) return;
  confirmed = true;
  try {
    localStorage.setItem(STORAGE_KEY, 'yes');
  } catch {
    // Private mode: remembered for this page only.
  }
  for (const listener of listeners) listener();
}

const editable = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement);

/**
 * A key from a real keyboard. An on-screen keyboard only sends keys while a text field has focus,
 * and then mostly as 229 or "Unidentified"; keys outside any field come from a real one.
 */
function onKeydown(e: KeyboardEvent) {
  if (!e.isTrusted || e.isComposing || e.keyCode === 229 || e.key === 'Unidentified' || e.key === 'Process') return;
  if (editable(e.target)) return;
  confirmKeyboard();
}

function subscribe(listener: () => void) {
  const queries = [matchMedia(COARSE), matchMedia(FINE)];
  if (listeners.size === 0) document.addEventListener('keydown', onKeydown, true);
  listeners.add(listener);
  for (const query of queries) query.addEventListener('change', listener);
  return () => {
    listeners.delete(listener);
    for (const query of queries) query.removeEventListener('change', listener);
    if (listeners.size === 0) document.removeEventListener('keydown', onKeydown, true);
  };
}

const hasKeyboard = () => isConfirmed() || !matchMedia(COARSE).matches || matchMedia(FINE).matches;

/**
 * True unless this looks like a touch-only device. The server, and the first render in the
 * browser, assume a keyboard: most players have one, and their editor should not wait.
 */
export function useKeyboard(): boolean {
  return useSyncExternalStore(subscribe, hasKeyboard, () => true);
}
