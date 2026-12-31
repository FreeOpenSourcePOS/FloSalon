'use client';

import 'flag-icons/css/flag-icons.min.css';
import { Check, ChevronDown, Search } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslations } from 'use-intl';
import { COUNTRIES, getLocalizedCountryName, sortCountriesByLocalizedName } from '@/lib/countries';
import { LANGUAGES } from '@/lib/i18n/languages';
import { dialCodeFor } from '@/lib/phone';
import { cn } from '@/lib/utils';
import { usePrefsStore } from '@/store/prefs';
import { CONTROL } from '@/components/ui/input';

/** Named after Saint Helena, their parent territory, in the flag set. */
const FLAG_NAMES: Record<string, string> = { AC: 'sh-ac', TA: 'sh-ta' };

/** An image, because Windows has no flag emoji. */
function Flag({ code }: { code: string }) {
  return <span aria-hidden className={`fi fi-${FLAG_NAMES[code] ?? code.toLowerCase()} h-[0.9375rem] w-5 shrink-0 rounded-[3px] ring-1 ring-foreground/10`} />;
}

const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** Shows a flag and opens a searchable list. With `dialCodes` it is the compact start of a phone field. */
export function CountryPicker({ id, label: title, dialCodes, value, onChange }: {
  id?: string;
  label: string;
  dialCodes?: boolean;
  value: string;
  onChange: (code: string) => void;
}) {
  const t = useTranslations('common');
  const locale = LANGUAGES[usePrefsStore((state) => state.language)].locale;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  const countries = useMemo(
    () => sortCountriesByLocalizedName(COUNTRIES, locale).map(({ code, name }) => {
      const label = getLocalizedCountryName(code, locale);
      return { code, label, dial: dialCodeFor(code), words: fold(`${label} ${name}`) };
    }),
    [locale],
  );

  const shown = useMemo(() => {
    const wanted = fold(query.trim());
    if (!wanted) return countries;
    if (dialCodes && /^\+?\d+$/.test(wanted)) return countries.filter(({ dial }) => dial.startsWith(`+${wanted.replace('+', '')}`));
    return countries.filter(({ code, words }) => words.includes(wanted) || code.toLowerCase() === wanted);
  }, [countries, query, dialCodes]);

  useEffect(() => {
    if (open) listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const onOpenChange = (next: boolean) => {
    if (next) {
      setQuery('');
      setActive(Math.max(0, countries.findIndex(({ code }) => code === value)));
    }
    setOpen(next);
  };

  const pick = (code: string) => {
    onChange(code);
    setOpen(false);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') setActive((index) => Math.min(index + 1, shown.length - 1));
    else if (event.key === 'ArrowUp') setActive((index) => Math.max(index - 1, 0));
    else if (event.key === 'Enter') { if (shown[active]) pick(shown[active].code); }
    else return;
    event.preventDefault();
  };

  const name = getLocalizedCountryName(value, locale);

  return (
    // Modal, so the list also scrolls when it opens from a dialog.
    <Popover.Root open={open} onOpenChange={onOpenChange} modal>
      <Popover.Trigger
        type="button"
        id={id}
        aria-label={`${title}: ${name}${dialCodes ? ` ${dialCodeFor(value)}` : ''}`}
        className={cn(CONTROL, 'flex items-center gap-2 ps-3 pe-2 tabular-nums', dialCodes && 'w-auto shrink-0')}
      >
        <Flag code={value} />
        <span className="min-w-0 flex-1 truncate text-start">{dialCodes ? dialCodeFor(value) : name}</span>
        <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          collisionPadding={8}
          // The list's own effect runs before it is placed on screen.
          onOpenAutoFocus={() => requestAnimationFrame(() => listRef.current?.children[active]?.scrollIntoView({ block: 'center' }))}
          className="z-50 flex h-[min(20rem,var(--radix-popover-content-available-height))] w-[max(18rem,var(--radix-popover-trigger-width))] flex-col overflow-hidden rounded-xl border border-border bg-card text-sm text-card-foreground shadow-lg outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-3">
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <input
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={shown[active] ? `${listId}-${shown[active].code}` : undefined}
              aria-label={title}
              placeholder={title}
              autoComplete="off"
              value={query}
              onChange={(event) => { setQuery(event.target.value); setActive(0); }}
              onKeyDown={onKeyDown}
              className="h-10 w-full min-w-0 bg-transparent outline-none placeholder:text-muted-foreground"
            />
          </div>
          <ul ref={listRef} id={listId} role="listbox" aria-label={title} className="min-h-0 overflow-y-auto p-1.5">
            {shown.map(({ code, label, dial }, index) => (
              <li
                key={code}
                id={`${listId}-${code}`}
                role="option"
                aria-selected={code === value}
                onClick={() => pick(code)}
                onPointerMove={() => setActive(index)}
                // Flags load only for rows near the visible part.
                className={cn('flex h-9 cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 [contain-intrinsic-size:auto_2.25rem] [content-visibility:auto]', index === active && 'bg-secondary')}
              >
                <Flag code={code} />
                <span className="min-w-0 flex-1 truncate">{label}</span>
                {code === value && <Check className="size-4 shrink-0 text-primary" />}
                {dialCodes && <bdi className="shrink-0 tabular-nums text-muted-foreground">{dial}</bdi>}
              </li>
            ))}
          </ul>
          {shown.length === 0 && <p className="flex-1 px-3 text-center text-muted-foreground">{t('noResults')}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
