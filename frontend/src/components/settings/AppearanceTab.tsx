'use client';

import { Check, Monitor, Moon, Palette, Sun } from 'lucide-react';
import { useId, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import { accentColor, accents, DEFAULT_ACCENT } from '@/lib/theme-palette.mjs';
import { cn } from '@/lib/utils';
import { usePrefsStore, type ThemeMode } from '@/store/prefs';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { Segmented } from '@/components/ui/segmented';

export default function AppearanceTab() {
  const t = useTranslations('appearance');
  const tc = useTranslations('common');
  const ts = useTranslations('settings');
  const apiError = useApiError();
  const { accent, mode, apply } = usePrefsStore();
  const [saving, setSaving] = useState(false);
  const pickerId = useId();
  const color = accentColor(accent) ?? accents[DEFAULT_ACCENT];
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
    <Section icon={Palette} color="accent" title={ts('tabs.appearance')}>
      <div className="space-y-6 p-5">
        <p className="text-sm text-muted-foreground">{t('storeWide')}</p>
        <div>
          <h3 className="mb-2.5 text-sm font-medium">{t('theme')}</h3>
          <Segmented<ThemeMode>
            label={t('theme')}
            value={mode}
            onChange={(next) => { if (!saving) void save({ mode: next }); }}
            className="[&>label]:min-h-9"
            options={[{ value: 'light', label: t('light'), icon: Sun }, { value: 'dark', label: t('dark'), icon: Moon }, { value: 'system', label: t('system'), icon: Monitor }]}
          />
        </div>
        <div>
          <h3 className="mb-2.5 text-sm font-medium">{t('accent')}</h3>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3" role="group" aria-label={t('accent')}>
            {(Object.keys(accents) as (keyof typeof accents)[]).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={accent === key}
                disabled={saving}
                onClick={() => void save({ accent: key })}
                className={cn(
                  'flex min-h-12 items-center gap-3 rounded-xl border px-3 text-start text-sm font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
                  accent === key ? 'border-ring bg-accent text-accent-foreground' : 'border-border hover:bg-secondary',
                )}
              >
                <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-full border border-black/10 text-white" style={{ backgroundColor: accents[key] }}>
                  {accent === key && <Check className="size-3.5" />}
                </span>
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
              className="h-9 w-14 cursor-pointer rounded-lg border border-input bg-transparent p-1"
            />
            {draft && draft !== color && <Button size="sm" disabled={saving} onClick={() => void save({ accent: draft })}>{t('useColor')}</Button>}
            {accent !== DEFAULT_ACCENT && <Button variant="ghost" size="sm" disabled={saving} onClick={() => void save({ accent: DEFAULT_ACCENT })}>{t('reset')}</Button>}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">{t('contrastHint')}</p>
        </div>
      </div>
    </Section>
  );
}
