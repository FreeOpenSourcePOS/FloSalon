'use client';

/** Allergies and health notes, kept only with the client's consent, and the patch tests. */
import { Plus } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { instantOf, localOf } from '@shared/calendar';
import { PATCH_TEST_RESULTS, type ClientCard, type PatchTestResult } from '@shared/client-types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Check, Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { useAuthStore, useCan } from '@/store/auth';

const MAX_NOTE = 1000;

export function HealthTab({ card, reload }: { card: ClientCard; reload: () => Promise<void> }) {
  return (
    <div className="space-y-4">
      {/* Starts again with what is stored whenever that changes. */}
      <HealthForm key={card.health!.updated_at ?? ''} card={card} reload={reload} />
      <PatchTests card={card} reload={reload} />
    </div>
  );
}

function HealthForm({ card, reload }: { card: ClientCard; reload: () => Promise<void> }) {
  const t = useTranslations('clients');
  const tc = useTranslations('common');
  const tcal = useTranslations('calendar');
  const apiError = useApiError();
  const { date } = useFormat();
  const canEdit = useCan('health.edit') && !card.client.erased_at;
  const health = card.health!;
  const id = card.client.id;
  const [allergies, setAllergies] = useState(health.allergies ?? '');
  const [notes, setNotes] = useState(health.health_notes ?? '');
  const [guardian, setGuardian] = useState(health.guardian_name ?? '');
  const [consent, setConsent] = useState(!!health.consent_at);
  const [withdrawing, setWithdrawing] = useState(false);
  const [busy, setBusy] = useState(false);

  async function send(request: () => Promise<unknown>) {
    setBusy(true);
    try {
      await request();
      toast.success(tc('saved'));
      setWithdrawing(false);
      await reload();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
    setBusy(false);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void send(() => api.put(`/clients/${id}/health`, { allergies, health_notes: notes, guardian_name: guardian, consent }));
  }

  const note = health.consent_at
    ? t('agreedOn', { date: date(health.consent_at), name: health.consent_by_name ?? '—' })
    : health.withdrawn_at ? t('withdrawnOn', { date: date(health.withdrawn_at) }) : null;

  return (
    <Card className="space-y-4 p-5">
      {card.client.notes && (
        <div className="text-sm">
          <p className="font-medium">{tcal('notes')}</p>
          <p className="whitespace-pre-wrap rounded-lg bg-secondary px-3 py-2">{card.client.notes}</p>
        </div>
      )}
      <form onSubmit={save} className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label={t('allergies')} htmlFor="health_allergies">
            <Textarea id="health_allergies" rows={3} maxLength={MAX_NOTE} value={allergies} readOnly={!canEdit} onChange={(e) => setAllergies(e.target.value)} />
          </Field>
          <Field label={t('healthNotes')} htmlFor="health_notes">
            <Textarea id="health_notes" rows={3} maxLength={MAX_NOTE} value={notes} readOnly={!canEdit} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </div>
        <Field label={t('guardian')} htmlFor="health_guardian" hint={t('guardianHint')} className="max-w-md">
          <Input id="health_guardian" maxLength={200} value={guardian} readOnly={!canEdit} onChange={(e) => setGuardian(e.target.value)} />
        </Field>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
        {canEdit && (
          <>
            <Check id="health_consent" label={t('consent')} checked={consent} onChange={setConsent} />
            {!consent && <p role="status" className="text-xs text-muted-foreground">{t('consentFirst')}</p>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy || !consent}>{tc('save')}</Button>
              {health.consent_at && <Button type="button" variant="outline" onClick={() => setWithdrawing(true)}>{t('withdraw')}</Button>}
            </div>
          </>
        )}
      </form>
      <Modal open={withdrawing} onClose={() => setWithdrawing(false)} title={t('withdraw')} className="max-w-md">
        <div className="space-y-4">
          <p className="text-sm">{t('withdrawText')}</p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setWithdrawing(false)}>{tc('back')}</Button>
            <Button variant="destructive" disabled={busy} onClick={() => void send(() => api.post(`/clients/${id}/health/withdraw`))}>{t('withdraw')}</Button>
          </div>
        </div>
      </Modal>
    </Card>
  );
}

function PatchTests({ card, reload }: { card: ClientCard; reload: () => Promise<void> }) {
  const t = useTranslations('clients');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { date, dateTime } = useFormat();
  const canEdit = useCan('health.edit') && !card.client.erased_at;
  const [recording, setRecording] = useState(false);
  const tests = card.patch_tests ?? [];
  const agreed = !!card.health?.consent_at;

  async function setResult(id: string, result: PatchTestResult) {
    try {
      await api.put(`/clients/patch-tests/${id}`, { result });
      toast.success(tc('saved'));
      await reload();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
  }

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">{t('patchTests')}</h2>
        {canEdit && agreed && (
          <Button size="sm" variant="outline" onClick={() => setRecording(true)}><Plus aria-hidden="true" className="size-4" /> {t('recordTest')}</Button>
        )}
      </div>
      {canEdit && !agreed && <p className="mt-2 text-sm text-muted-foreground">{t('testNeedsConsent')}</p>}
      {!tests.length ? <p className="mt-2 text-sm text-muted-foreground">{t('noTests')}</p> : (
        <ul className="mt-2 divide-y divide-border text-sm">
          {tests.map((test) => (
            <li key={test.id} className="flex flex-wrap items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="font-medium">{test.category_name}</p>
                <p className="text-xs text-muted-foreground">
                  {[dateTime(test.tested_at), test.valid_until && t('validTo', { date: date(test.valid_until) }), test.recorded_by_name]
                    .filter(Boolean).join(' · ')}
                </p>
                {test.note && <p className="whitespace-pre-wrap text-xs">{test.note}</p>}
              </div>
              {canEdit ? (
                <Select aria-label={`${t('result')}: ${test.category_name}`} value={test.result} className="w-40" onChange={(e) => void setResult(test.id, e.target.value as PatchTestResult)}>
                  {PATCH_TEST_RESULTS.map((result) => <option key={result} value={result}>{t(`results.${result}`)}</option>)}
                </Select>
              ) : <Badge tone={test.result === 'passed' ? 'success' : 'warning'}>{t(`results.${test.result}`)}</Badge>}
            </li>
          ))}
        </ul>
      )}
      {recording && <RecordTest customerId={card.client.id} onClose={() => setRecording(false)} onSaved={reload} />}
    </Card>
  );
}

function RecordTest({ customerId, onClose, onSaved }: { customerId: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const t = useTranslations('clients');
  const tc = useTranslations('common');
  const tp = useTranslations('products');
  const apiError = useApiError();
  const timezone = useAuthStore((state) => state.tenant?.timezone) || 'UTC';
  const [categories, setCategories] = useState<{ id: string; name: string }[] | null>(null);
  const [category, setCategory] = useState('');
  const [when, setWhen] = useState(() => localOf(Date.now(), timezone));
  const [result, setResult] = useState<PatchTestResult>('pending');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get('/categories')
      .then(({ data }) => setCategories(data.categories.filter((row: { patch_test_valid_days: number | null }) => row.patch_test_valid_days)))
      .catch((err) => toast.error(apiError(err, tc('loadFailed'))));
  }, [apiError, tc]);

  async function save(event: FormEvent) {
    event.preventDefault();
    const instant = instantOf(when, timezone);
    if (instant === null) return void toast.error(t('badTime'));
    setBusy(true);
    try {
      await api.post(`/clients/${customerId}/patch-tests`, { category_id: category, tested_at: new Date(instant).toISOString(), result, note });
      toast.success(tc('saved'));
      onClose();
      await onSaved();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={t('recordTest')} className="max-w-md">
      {categories && !categories.length ? <p className="text-sm">{t('noRules')}</p> : (
        <form onSubmit={save} className="space-y-4">
          <Field label={tp('category')} htmlFor="test_category">
            <Select id="test_category" value={category} required autoFocus onChange={(e) => setCategory(e.target.value)}>
              <option value="">{categories ? t('chooseCategory') : tc('loading')}</option>
              {categories?.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
            </Select>
          </Field>
          <Field label={t('testedAt')} htmlFor="test_when">
            <Input id="test_when" type="datetime-local" max={localOf(Date.now(), timezone)} value={when} required onChange={(e) => setWhen(e.target.value)} />
          </Field>
          <Field label={t('result')} htmlFor="test_result">
            <Select id="test_result" value={result} onChange={(e) => setResult(e.target.value as PatchTestResult)}>
              {PATCH_TEST_RESULTS.map((value) => <option key={value} value={value}>{t(`results.${value}`)}</option>)}
            </Select>
          </Field>
          <Field label={t('testNote')} htmlFor="test_note">
            <Input id="test_note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Button type="submit" size="lg" className="w-full" disabled={busy}>{tc('save')}</Button>
        </form>
      )}
    </Modal>
  );
}
