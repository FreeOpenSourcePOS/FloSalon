'use client';

import { CircleAlert } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type FocusEvent, type FormEvent, type ReactNode, type RefObject } from 'react';
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import { cn } from '@/lib/utils';

type Control = HTMLInputElement | HTMLTextAreaElement;
type Note = { text: string; tone: 'error' | 'info' };

const NoteContext = createContext<((note: Note | null) => void) | null>(null);
export const useHasNotePlace = () => useContext(NoteContext) !== null;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Long enough for a click to land before a new message moves the button under it. */
const SETTLE_MS = 200;

/** Shows what is wrong with the control inside it, in place of the hint. */
export function WithNote({ id, hint, children }: { id?: string; hint?: ReactNode; children: ReactNode }) {
  const [note, setNote] = useState<Note | null>(null);
  return (
    <NoteContext.Provider value={setNote}>
      {children}
      <div id={id && `${id}-note`} aria-live="polite">
        {(note || hint) && (
          <p className={cn('mt-1 text-xs', note?.tone === 'error' ? 'flex gap-1 font-medium text-destructive' : 'text-muted-foreground')}>
            {note?.tone === 'error' && <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />}
            {note ? <span>{note.text}</span> : hint}
          </p>
        )}
      </div>
    </NoteContext.Provider>
  );
}

/** Goes through React's own change handling, so the form's state follows. */
function setText(el: Control, text: string) {
  const prototype = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(el, text);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Drops spaces nobody means to type: around the text, and doubled inside a single line. */
const tidy = (el: Control) => (el instanceof HTMLTextAreaElement ? el.value.trimEnd() : el.value.replace(/\s+/g, ' ').trim());

/**
 * Checks a control while it is used. An unfinished value is left alone until the person moves on; a value that
 * is already past its limit is marked at once. A mark goes away as soon as the value is right.
 * `problem` is a check of the caller's own, and `early` marks it while typing.
 */
export function useFieldCheck(ref: RefObject<Control | null>, value: unknown, problem?: string, early = false) {
  const t = useTranslations('checks');
  const { number } = useFormat();
  const setPlace = useContext(NoteContext);
  const [note, setNote] = useState<Note | null>(null);
  const [, recheck] = useState(0);
  const state = useRef({ value, typing: false, edited: false, revealed: false, tidying: false, info: '' });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  function find(el: Control): { text: string; early?: boolean } | null {
    const { validity } = el;
    if (el instanceof HTMLInputElement) {
      if (validity.rangeOverflow) return { text: t('max', { max: number(Number(el.max)) }), early: true };
      if (validity.rangeUnderflow) return { text: t('min', { min: number(Number(el.min)) }) };
      if (el.type === 'number' && (validity.badInput || validity.stepMismatch)) return { text: t('number') };
    }
    if (validity.valueMissing || (el.required && !el.value.trim())) return { text: t('required') };
    if (el.type === 'email' && el.value && (validity.typeMismatch || !EMAIL.test(el.value))) return { text: t('email') };
    if (validity.tooShort) return { text: t('tooShort', { min: number(el.minLength) }) };
    if (validity.patternMismatch) return { text: el.title || t('number') };
    return problem ? { text: problem, early } : null;
  }

  // Runs after every render, because only the control itself knows whether its value is right.
  // It cannot loop: an equal note is kept, so the second run changes nothing.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const now = state.current;
    if (value !== now.value && !now.typing) Object.assign(now, { edited: false, revealed: false, info: '' });
    now.value = value;
    now.typing = false;

    const found = find(el);
    // Also stops the form from being sent. A stored value nobody touched does not.
    el.setCustomValidity(found && now.edited && !el.validity.valueMissing ? found.text : '');
    if (!found) now.revealed = false;
    const next: Note | null = found && now.edited && (now.revealed || found.early) ? { text: found.text, tone: 'error' }
      : now.info ? { text: now.info, tone: 'info' } : null;
    setNote((current) => (current?.text === next?.text && current?.tone === next?.tone ? current : next));
  });

  useEffect(() => {
    setPlace?.(note);
  }, [note, setPlace]);
  useEffect(() => () => {
    clearTimeout(timer.current);
    setPlace?.(null);
  }, [setPlace]);

  return {
    invalid: note?.tone === 'error',
    onChange() {
      Object.assign(state.current, { typing: true, edited: true });
      if (!state.current.tidying) state.current.info = '';
      recheck((n) => n + 1);
    },
    onFocus() {
      clearTimeout(timer.current);
    },
    onBlur(event: FocusEvent<Control>) {
      const el = event.currentTarget;
      const now = state.current;
      if (!now.edited) return;
      let info = now.info;
      if (el.type === 'password') {
        info = el.value !== el.value.trim() ? t('passwordSpace') : '';
      } else if (el.type === 'text' || el.type === 'textarea') {
        const clean = tidy(el);
        if (clean !== el.value) {
          now.tidying = true;
          setText(el, clean);
          now.tidying = false;
          info = clean ? t('spacesRemoved') : '';
        }
      }
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        Object.assign(now, { revealed: true, info });
        recheck((n) => n + 1);
      }, SETTLE_MS);
    },
    /** The browser's own message is in the browser's language, so ours takes its place. */
    onInvalid(event: FormEvent<Control>) {
      event.preventDefault();
      const el = event.currentTarget;
      Object.assign(state.current, { edited: true, revealed: true });
      recheck((n) => n + 1);
      if (el.form?.querySelector('input:invalid, select:invalid, textarea:invalid') === el) el.focus();
    },
  };
}
