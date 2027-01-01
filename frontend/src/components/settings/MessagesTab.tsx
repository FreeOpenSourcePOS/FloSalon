'use client';

/** The salon's own message texts and when to follow up (docs/design/daily-running.md 1.3). */
import { MessageSquareText } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import {
  fillText, FOLLOW_UP_DAYS, MAX_MESSAGE_LENGTH, MESSAGE_KINDS, PLACEHOLDERS, type MessageKind, type MessageSettings,
} from '@shared/daily-types';
import { LoadFailed } from '@/components/reminders/LoadFailed';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { useAuthStore } from '@/store/auth';

type Form = Omit<MessageSettings, 'follow_up_days'> & { follow_up_days: string };
const formOf = (settings: MessageSettings): Form => ({ ...settings, follow_up_days: String(settings.follow_up_days) });
const TITLES = { reminder: 'reminderTitle', follow_up: 'followUpTitle', waitlist: 'waitlistTitle' } as const;

export default function MessagesTab() {
  const t = useTranslations('daily');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { number, fullDate, time } = useFormat();
  const salon = useAuthStore((state) => state.tenant?.business_name) || 'FloSalon';
  const [saved, setSaved] = useState<Form | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [opened] = useState(() => Date.now());

  useEffect(() => {
    let current = true;
    api.get<{ settings: MessageSettings }>('/reminders/settings').then(({ data }) => {
      if (!current) return;
      setSaved(formOf(data.settings));
      setForm(formOf(data.settings));
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [attempt]);

  if (failed) return <LoadFailed onRetry={() => { setFailed(false); setAttempt(attempt + 1); }} />;
  if (!form || !saved) return <Skeleton className="h-96 rounded-2xl" />;

  const changed = (Object.keys(form) as (keyof Form)[]).filter((key) => form[key] !== saved[key]);
  const sample = {
    client: t('sampleClient'), date: fullDate(opened + 86_400_000), time: time(opened), services: t('sampleService'), salon,
  };

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!changed.length || saving) return;
    setSaving(true);
    try {
      const body = Object.fromEntries(changed.map((key) => [key, key === 'follow_up_days' ? Number(form![key]) : form![key]]));
      const { data } = await api.put<{ settings: MessageSettings }>('/reminders/settings', body);
      setSaved(formOf(data.settings));
      setForm(formOf(data.settings));
      toast.success(tc('saved'));
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
    setSaving(false);
  }

  function textField(kind: MessageKind) {
    const key = `${kind}_text` as const;
    const id = `message_${kind}`;
    const value = form![key];
    const standard = t.raw(`standard.${kind}`) as string;
    const set = (text: string) => setForm((old) => ({ ...old!, [key]: text }));

    function insert(token: string) {
      const area = document.getElementById(id) as HTMLTextAreaElement;
      const next = value.slice(0, area.selectionStart) + token + value.slice(area.selectionEnd);
      if (next.length > MAX_MESSAGE_LENGTH) return;
      const caret = area.selectionStart + token.length;
      set(next);
      requestAnimationFrame(() => { area.focus(); area.setSelectionRange(caret, caret); });
    }

    return (
      <div key={kind} className="space-y-2">
        <Field label={t(TITLES[kind])} htmlFor={id} hint={t('characters', { count: number(value.length), max: number(MAX_MESSAGE_LENGTH) })}>
          <Textarea id={id} rows={3} maxLength={MAX_MESSAGE_LENGTH} placeholder={standard} value={value} onChange={(e) => set(e.target.value)} />
        </Field>
        <div role="group" aria-label={`${t('insert')}: ${t(TITLES[kind])}`} className="flex flex-wrap items-center gap-1.5">
          {PLACEHOLDERS.map((name) => (
            <Button key={name} type="button" size="sm" variant="outline" onClick={() => insert(`{${name}}`)}>
              <bdi dir="ltr">{`{${name}}`}</bdi>
            </Button>
          ))}
          <Button type="button" size="sm" variant="ghost" className="ms-auto" disabled={!value} onClick={() => set('')}>{t('useStandard')}</Button>
        </div>
        <div className="rounded-xl bg-secondary px-3.5 py-2.5 text-sm">
          <p className="text-xs text-muted-foreground">{t('preview')}</p>
          <p className="font-semibold">{salon}</p>
          <p className="whitespace-pre-wrap break-words">{fillText(value || standard, sample)}</p>
        </div>
      </div>
    );
  }

  return (
    <Section icon={MessageSquareText} color="blue" title={t('messages')}>
      <form onSubmit={save} className="space-y-6 p-5">
        <p className="text-sm text-muted-foreground">{t('bracesHint')}</p>
        {MESSAGE_KINDS.map(textField)}
        <Field label={t('followUpDays')} htmlFor="follow_up_days" hint={t('followUpNote')} className="max-w-md">
          <Input
            id="follow_up_days"
            type="number"
            min={FOLLOW_UP_DAYS.min}
            max={FOLLOW_UP_DAYS.max}
            step={1}
            required
            value={form.follow_up_days}
            onChange={(e) => setForm({ ...form, follow_up_days: e.target.value })}
          />
        </Field>
        <Button type="submit" disabled={saving || !changed.length}>{tc('save')}</Button>
      </form>
    </Section>
  );
}
