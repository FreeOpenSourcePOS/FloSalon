'use client';

import type { CurrentDay, DayEntry } from '@shared/cash-day';
import { HandCoins, LockKeyhole, Minus, Plus, Receipt, Tags } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { parseTimestamp, useFormat } from '@/hooks/useFormat';
import { useLive } from '@/hooks/useLive';
import api from '@/lib/api';
import { useCan } from '@/store/auth';
import { PayTips } from '@/components/pay/PayTips';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Notice } from '@/components/ui/notice';
import { Skeleton } from '@/components/ui/skeleton';
import { CloseDay } from './CloseDay';
import { Categories, EntryForm, type EntryKind } from './EntryForm';
import { useMethodName } from '@/components/tickets/useMethodName';
import { Entries, Summary } from './Report';

type Dialog = EntryKind | 'close' | 'categories' | 'tips';

export function Today() {
  const t = useTranslations('cash');
  const tr = useTranslations('receipt');
  const tc = useTranslations('common');
  const tp = useTranslations('payments');
  const { money, dateTime } = useFormat();
  const canSetUp = useCan('settings.manage');
  const canPayTips = useCan('tips.payout');
  const tpay = useTranslations('pay');
  const [data, setData] = useState<(CurrentDay & { long: boolean }) | null>(null);
  const [failed, setFailed] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [voiding, setVoiding] = useState<DayEntry | null>(null);
  const methodName = useMethodName();

  const load = useCallback(async () => {
    try {
      const { data: current } = await api.get<CurrentDay>('/cash/current');
      const opened = current.day && parseTimestamp(current.day.report.opened_at).getTime();
      setData({ ...current, long: !!opened && Date.now() - opened > 24 * 60 * 60 * 1000 });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useLive(['cash'], () => void load());

  const close = () => setDialog(null);
  const saved = () => { close(); void load(); };

  if (!data) {
    return failed ? (
      <p role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
        {tc('loadFailed')}
        <Button variant="outline" size="sm" onClick={() => void load()}>{tp('retry')}</Button>
      </p>
    ) : <Skeleton className="h-64 rounded-2xl" />;
  }
  if (!data.day) return <OpenDay suggested={data.suggested_float} onOpened={load} />;

  const { report } = data.day;
  const titles = { in: tr('dayIn'), out: tr('dayOut'), expense: tr('dayExpense'), close: t('closeDay'), categories: t('categories'), tips: tpay('payTips') };

  return (
    <div className="space-y-4">
      {data.long && <Notice role="status">{t('openLong')}</Notice>}
      <div className="flex flex-wrap items-center gap-2">
        <p className="me-auto text-sm text-muted-foreground">
          {t('openSince', { number: String(report.number), time: dateTime(report.opened_at), name: report.opened_by })}
        </p>
        <Button variant="outline" onClick={() => setDialog('in')}><Plus className="size-4" /> {tr('dayIn')}</Button>
        <Button variant="outline" onClick={() => setDialog('out')}><Minus className="size-4" /> {tr('dayOut')}</Button>
        <Button variant="outline" onClick={() => setDialog('expense')}><Receipt className="size-4" /> {tr('dayExpense')}</Button>
        {canPayTips && <Button variant="outline" onClick={() => setDialog('tips')}><HandCoins className="size-4" /> {tpay('payTips')}</Button>}
        {canSetUp && <Button variant="ghost" onClick={() => setDialog('categories')}><Tags className="size-4" /> {t('categories')}</Button>}
        <Button onClick={() => setDialog('close')}><LockKeyhole className="size-4" /> {t('closeDay')}</Button>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Card>
            <CardHeader><CardTitle>{tr('dayExpected')}</CardTitle></CardHeader>
            <CardContent>
              <dl className="text-sm">
                {report.methods.map((row) => (
                  <div key={row.method} className="flex justify-between gap-3 py-1">
                    <dt>{methodName(row.method)}</dt>
                    <dd className="font-semibold tabular-nums"><bdi>{money(row.expected)}</bdi></dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>{t('sales')}</CardTitle></CardHeader>
            <CardContent className="text-sm"><Summary report={report} /></CardContent>
          </Card>
        </div>
        <Card>
          <CardHeader><CardTitle>{t('entries')}</CardTitle></CardHeader>
          <CardContent className="text-sm">
            {report.entries.length
              ? <Entries entries={report.entries} onVoid={setVoiding} />
              : <p className="text-muted-foreground">{t('noEntries')}</p>}
          </CardContent>
        </Card>
      </div>

      <Modal open={!!dialog} onClose={close} title={dialog ? titles[dialog] : ''}>
        {(dialog === 'in' || dialog === 'out' || dialog === 'expense') && <EntryForm key={dialog} kind={dialog} onSaved={saved} />}
        {dialog === 'categories' && <Categories />}
        {dialog === 'tips' && <PayTips onPaid={() => void load()} />}
        {dialog === 'close' && <CloseDay day={data.day} onDone={saved} onChanged={load} />}
      </Modal>
      <Modal open={!!voiding} onClose={() => setVoiding(null)} title={t('void')}>
        {voiding && <VoidForm entry={voiding} onSaved={() => { setVoiding(null); void load(); }} />}
      </Modal>
    </div>
  );
}

function OpenDay({ suggested, onOpened }: { suggested: number; onOpened: () => Promise<void> }) {
  const t = useTranslations('cash');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { moneyStep } = useFormat();
  const [float, setFloat] = useState(String(suggested));
  const [busy, setBusy] = useState(false);

  async function open(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.post('/cash/open', { opening_float: float });
      toast.success(tc('done'));
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
    // Also after a refusal: someone else may have opened it.
    await onOpened();
    setBusy(false);
  }

  return (
    <Card className="mx-auto max-w-md">
      <CardHeader><CardTitle>{t('notOpen')}</CardTitle></CardHeader>
      <CardContent>
        <form onSubmit={open} className="space-y-4">
          <Field label={t('floatLabel')} htmlFor="cash_float" hint={t('floatHint')}>
            <Input id="cash_float" type="number" inputMode="decimal" min={0} step={moneyStep} required autoFocus value={float} onChange={(e) => setFloat(e.target.value)} />
          </Field>
          <Button type="submit" className="w-full" disabled={busy}>{t('openDay')}</Button>
        </form>
      </CardContent>
    </Card>
  );
}

function VoidForm({ entry, onSaved }: { entry: DayEntry; onSaved: () => void }) {
  const tr = useTranslations('receipt');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { money } = useFormat();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.post(`/cash/movements/${entry.id}/void`, { reason });
      toast.success(tc('done'));
      onSaved();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <p className="text-sm font-semibold tabular-nums"><bdi>{money(entry.amount)}</bdi>{entry.note && ` · ${entry.note}`}</p>
      <Field label={tr('dayReason')} htmlFor="void_reason">
        <Input id="void_reason" required autoFocus maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <Button type="submit" variant="destructive" className="w-full" disabled={busy}>{tc('save')}</Button>
    </form>
  );
}
