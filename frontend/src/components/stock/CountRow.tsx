'use client';

import { STOCK_LIMITS, type CountLine } from '@shared/stock-types';
import { Check, CircleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { Input } from '@/components/ui/input';

export type SaveState = 'saving' | 'saved' | 'failed' | 'changed';

const countOf = (text: string) => (text.trim() === '' ? null : Number(text));

/** One product of the walk round: a big field that saves itself when left. */
export function CountRow({ line, state, again, hidden, onSave, onInvalid }: {
  line: CountLine;
  state?: SaveState;
  /** The server wants it counted again, so the same number is saved too. */
  again: boolean;
  hidden: boolean;
  /** `seen` is when the number shown before typing was counted. */
  onSave: (counted: number | null, seen: string | null) => void;
  onInvalid: () => void;
}) {
  const t = useTranslations('stock');
  const tc = useTranslations('common');
  // Null shows what is saved; else what has been typed here.
  const [draft, setDraft] = useState<string | null>(null);
  const seen = useRef<string | null>(null);
  const te = useTranslations('sell.errors');

  // Once the list shows what was typed, later changes from elsewhere show too.
  // Only when a save or the list changes, never while typing.
  useEffect(() => {
    // Someone else's number is shown instead of the one typed without knowing of it.
    if (state === 'changed') setDraft(null);
    if (state === 'saved') setDraft((now) => (now !== null && countOf(now) === line.counted ? null : now));
  }, [state, line.counted]);

  function leave(input: HTMLInputElement) {
    if (draft === null) return;
    // Text that is no number reads as empty, which would take the count back.
    if (input.validity.badInput || input.validity.rangeUnderflow || input.validity.rangeOverflow || input.validity.stepMismatch) return onInvalid();
    const counted = countOf(draft);
    if (counted === line.counted && !again && state !== 'failed') return setDraft(null);
    onSave(counted, seen.current);
  }

  function enter(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (again && draft === null && line.counted !== null) onSave(line.counted, line.counted_at);
    const inputs = [...event.currentTarget.closest('ul')!.querySelectorAll<HTMLInputElement>('li:not([hidden]) input')];
    const next = inputs[inputs.indexOf(event.currentTarget) + 1];
    if (next) next.focus();
    else event.currentTarget.blur();
  }

  const id = `count_${line.product_id}`;
  return (
    <li hidden={hidden} className="flex items-center gap-3 px-4 py-3">
      <label htmlFor={id} className="min-w-0 flex-1 break-words font-medium">
        {line.product_name}
        {line.sku && <bdi dir="ltr" className="block text-xs font-normal text-muted-foreground">{line.sku}</bdi>}
      </label>
      <div className="w-32 shrink-0">
        <Input
          id={id} type="number" inputMode="decimal" min={0} step="0.001" max={STOCK_LIMITS.maxQuantity}
          className="h-12 text-center text-xl"
          value={draft ?? line.counted ?? ''}
          onChange={(e) => {
            if (draft === null) seen.current = line.counted_at;
            setDraft(e.target.value);
          }}
          onBlur={(e) => leave(e.currentTarget)}
          onKeyDown={enter}
          onWheel={(e) => e.currentTarget.blur()}
        />
        <p className="mt-1 flex min-h-4 items-center justify-center gap-1 text-xs text-muted-foreground" role="status">
          {state === 'saving' && t('saving')}
          {state === 'saved' && draft === null && <><Check aria-hidden="true" className="size-3.5" /> {tc('saved')}</>}
          {state === 'changed' && draft === null && <span className="font-medium text-destructive">{te('stale')}</span>}
          {state === 'failed' && (
            <span className="flex items-center gap-1 font-medium text-destructive"><CircleAlert aria-hidden="true" className="size-3.5" /> {t('notSaved')}</span>
          )}
        </p>
      </div>
    </li>
  );
}
