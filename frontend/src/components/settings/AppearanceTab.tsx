'use client';

import { useId, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import { accentColor, accents, DEFAULT_ACCENT } from '@/lib/theme-palette.mjs';
import { cn } from '@/lib/utils';
import { usePrefsStore, type ThemeMode } from '@/store/prefs';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

const optionClass = (active: boolean) =>
  cn('inline-flex min-h-10 items-center gap-2 rounded-md border px-3 text-sm', active ? 'border-[var(--ring)] bg-[var(--accent)] text-[var(--accent-foreground)]' : 'border-[var(--border)]');

export default function AppearanceTab() {
  const t = useTranslations('appearance');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { accent, mode, apply } = usePrefsStore();
  const [saving, setSaving] = useState(false);
  const pickerId = useId();
  const color = accentColor(accent) ?? accents.rose;
  const [draft, setDraft] = useState<string | null>(null);

  async function save(next: { accent?: string; mode?: ThemeMode }) {
    const before = { accent, mode };
    setSaving(true);
    await apply(next);
    try {
      await api.put('/settings/business', {
        ...(next.accent ? { theme_accent: next.accent } : {}),
        ...(next.mode ? { theme_mode: next.mode } : {}),
      });
    } catch (err) {
      await apply(before);
      toast.error(apiError(err, tc('saveFailed')));
    } finally {
      setDraft(null);
      setSaving(false);
    }
  }

  return (
    <Card className="max-w-2xl">
      <CardContent className="space-y-6 pt-4">
        <p className="text-sm text-[var(--muted-foreground)]">{t('storeWide')}</p>
        <div>
          <h2 className="mb-2 text-sm font-medium">{t('theme')}</h2>
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('theme')}>
            {(['light', 'dark', 'system'] as const).map((option) => (
              <button key={option} type="button" aria-pressed={mode === option} disabled={saving} className={optionClass(mode === option)} onClick={() => void save({ mode: option })}>
                {t(option)}
              </button>
            ))}
          </div>
        </div>
        <div>
          <h2 className="mb-2 text-sm font-medium">{t('accent')}</h2>
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('accent')}>
            {(Object.keys(accents) as (keyof typeof accents)[]).map((key) => (
              <button key={key} type="button" aria-pressed={accent === key} disabled={saving} className={optionClass(accent === key)} onClick={() => void save({ accent: key })}>
                <span aria-hidden="true" className="h-4 w-4 rounded-full border border-black/10" style={{ backgroundColor: accents[key] }} />
                {t(`colors.${key}`)}
              </button>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <label htmlFor={pickerId} className="text-sm">{t('custom')}</label>
            <input
              id={pickerId}
              type="color"
              value={draft ?? color}
              onChange={(event) => setDraft(event.target.value.toUpperCase())}
              className="h-9 w-14 cursor-pointer rounded-md border border-[var(--input)] bg-transparent p-1"
            />
            {draft && draft !== color && <Button size="sm" disabled={saving} onClick={() => void save({ accent: draft })}>{t('useColor')}</Button>}
            {accent !== DEFAULT_ACCENT && <Button variant="ghost" size="sm" disabled={saving} onClick={() => void save({ accent: DEFAULT_ACCENT })}>{t('reset')}</Button>}
          </div>
          <p className="mt-2 text-xs text-[var(--muted-foreground)]">{t('contrastHint')}</p>
        </div>
      </CardContent>
    </Card>
  );
}
