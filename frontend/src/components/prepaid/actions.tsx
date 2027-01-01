'use client';

/** Extend, share, give back, adjust, cancel, new code and check. */
import type { CheckAnswer, PrepaidEntryView } from '@shared/prepaid-types';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Check, Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { SearchInput } from '@/components/ui/search-input';
import { Select } from '@/components/ui/select';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Customer } from '@/lib/types';
import { requestId } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { ActionForm, Reason, useAction, type ActionProps } from './ActionForm';
import { useLeftText } from './holding';

export function ExtendForm(props: ActionProps) {
  const t = useTranslations('prepaid');
  const timezone = useAuthStore((state) => state.tenant?.timezone) || 'UTC';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
  const [date, setDate] = useState(props.held.ends_on ?? '');
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const { busy, send, notice } = useAction(props);
  return (
    <ActionForm
      title={t('extend')} effect={t('extendEffect')} notice={notice} busy={busy} onClose={props.onClose}
      onSubmit={() => void send('extend', { ends_on: open ? null : date, reason })}
    >
      {!open && (
        <Field label={t('newEnd')} htmlFor="prepaid_end">
          <Input id="prepaid_end" type="date" required min={today} autoFocus value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      )}
      <Check id="prepaid_no_end" label={t('noEnd')} checked={open} onChange={setOpen} />
      <Reason value={reason} onChange={setReason} />
    </ActionForm>
  );
}

export function ShareForm(props: ActionProps) {
  const t = useTranslations('prepaid');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [people, setPeople] = useState(props.held.people);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<{ q: string; rows: Customer[] } | null>(null);
  const { busy, send, notice } = useAction(props);
  const q = search.trim();

  useEffect(() => {
    if (q.length < 2) return;
    let current = true;
    const timer = setTimeout(() => {
      api.get('/customers', { params: { search: q, per_page: 8 } })
        .then(({ data }) => { if (current) setFound({ q, rows: data.data }); })
        .catch((err) => toast.error(apiError(err, tc('loadFailed'))));
    }, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [q, apiError, tc]);

  const taken = new Set([props.held.customer_id, ...people.map((person) => person.customer_id)]);
  const results = q.length >= 2 && found?.q === q ? found.rows.filter((row) => !taken.has(row.id)) : null;
  return (
    <ActionForm
      title={t('share')} effect={t('shareEffect')} notice={notice} busy={busy} onClose={props.onClose}
      onSubmit={() => void send('people', { customer_ids: people.map((person) => person.customer_id) })}
    >
      <ul className="space-y-1 text-sm">
        {!people.length && <li className="text-muted-foreground">{t('nobody')}</li>}
        {people.map((person) => (
          <li key={person.customer_id} className="flex items-center justify-between gap-3">
            <span className="min-w-0 truncate">{person.name}</span>
            <IconButton
              type="button" icon={X} label={tc('remove')} name={person.name}
              onClick={() => setPeople(people.filter((one) => one !== person))}
            />
          </li>
        ))}
      </ul>
      <SearchInput label={t('addPerson')} value={search} onChange={setSearch} />
      {results && !results.length && <p role="status" className="text-sm text-muted-foreground">{tc('noResults')}</p>}
      {!!results?.length && (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
          {results.map((row) => (
            <li key={row.id}>
              <button
                type="button"
                onClick={() => { setPeople([...people, { customer_id: row.id, name: row.name }]); setSearch(''); }}
                className="flex w-full justify-between gap-3 px-3.5 py-2 text-start text-sm outline-none hover:bg-secondary focus-visible:bg-secondary"
              >
                <span className="truncate">{row.name}</span>
                <bdi dir="ltr" className="text-muted-foreground">{row.phone}</bdi>
              </button>
            </li>
          ))}
        </ul>
      )}
    </ActionForm>
  );
}

/** What each ticket line of a paid bill still holds. */
export function paidUses(entries: PrepaidEntryView[]) {
  const lines = new Map<number, { sessions: number; amount: number; bill: string | null; date: string }>();
  for (const entry of entries) {
    if (entry.order_item_id === null || (entry.reason !== 'used' && entry.reason !== 'give_back')) continue;
    const line = lines.get(entry.order_item_id) ?? { sessions: 0, amount: 0, bill: null, date: entry.business_date };
    lines.set(entry.order_item_id, {
      ...line, sessions: line.sessions - entry.sessions, amount: line.amount - entry.amount,
      bill: line.bill ?? (entry.reason === 'used' ? entry.bill_number : null),
    });
  }
  return [...lines].filter(([, line]) => line.bill && (line.sessions > 0 || line.amount > 0.0001));
}

export function GiveBackForm({ entries, ...props }: ActionProps & { entries: PrepaidEntryView[] }) {
  const t = useTranslations('prepaid');
  const { money, number, date } = useFormat();
  const uses = paidUses(entries);
  const [line, setLine] = useState('');
  const [reason, setReason] = useState('');
  const request = useRef(requestId());
  const { busy, send, notice } = useAction(props);
  return (
    <ActionForm
      title={t('giveBack')} effect={uses.length ? t('giveBackEffect') : t('giveBackNone')} notice={notice} busy={busy}
      blocked={!uses.length} onClose={props.onClose}
      onSubmit={() => void send('give-back', { order_item_id: Number(line), reason, client_request_id: request.current })}
    >
      {uses.length > 0 && (
        <>
          <Field label={t('giveBackWhich')} htmlFor="prepaid_line">
            <Select id="prepaid_line" required value={line} onChange={(e) => setLine(e.target.value)}>
              <option value="" disabled />
              {uses.map(([id, use]) => (
                <option key={id} value={id}>
                  {[t('bill', { number: use.bill! }), date(use.date), use.sessions > 0 ? t('sessionsChange', { count: number(use.sessions) }) : money(use.amount)].join(' · ')}
                </option>
              ))}
            </Select>
          </Field>
          <Reason value={reason} onChange={setReason} />
        </>
      )}
    </ActionForm>
  );
}

export function AdjustForm(props: ActionProps) {
  const t = useTranslations('prepaid');
  const { money, number, moneyStep, roundMoney } = useFormat();
  const { held } = props;
  const voucher = held.kind === 'voucher';
  const [group, setGroup] = useState(0);
  const [change, setChange] = useState('');
  const [reason, setReason] = useState('');
  const request = useRef(requestId());
  const { busy, send, notice } = useAction(props);
  const left = voucher ? held.balance.amount : held.groups[group]?.sessions_left ?? 0;
  const after = roundMoney(left + (Number(change) || 0));
  return (
    <ActionForm
      title={t('adjust')} notice={notice} busy={busy} blocked={after < 0 || !Number(change)} onClose={props.onClose}
      effect={t('adjustEffect', { left: voucher ? money(Math.max(0, after)) : number(Math.max(0, after)) })}
      onSubmit={() => void send('adjust', {
        ...(voucher ? { amount: Number(change) } : { group, sessions: Number(change) }), reason, client_request_id: request.current,
      })}
    >
      {!voucher && held.groups.length > 1 && (
        <Field label={t('adjustWhich')} htmlFor="prepaid_group">
          <Select id="prepaid_group" value={group} onChange={(e) => setGroup(Number(e.target.value))}>
            {held.groups.map((one) => <option key={one.index} value={one.index}>{one.service_names.join(', ')}</option>)}
          </Select>
        </Field>
      )}
      <Field label={voucher ? t('adjustAmount') : t('adjustSessions')} htmlFor="prepaid_change" hint={t('adjustHint')}>
        <Input
          id="prepaid_change" type="number" inputMode="decimal" required autoFocus step={voucher ? moneyStep : 1}
          value={change} onChange={(e) => setChange(e.target.value)} problem={after < 0 ? t('tooMuch') : undefined} early
        />
      </Field>
      <Reason value={reason} onChange={setReason} />
    </ActionForm>
  );
}

/** Cancel and new code ask only why. */
export function ReasonForm({ action, ...props }: ActionProps & { action: 'cancel' | 'reissue' }) {
  const t = useTranslations('prepaid');
  const leftText = useLeftText();
  const [reason, setReason] = useState('');
  const { busy, send, notice } = useAction(props);
  return (
    <ActionForm
      title={t(action)} effect={action === 'cancel' ? t('cancelEffect', { left: leftText(props.held) }) : t('reissueEffect')}
      destructive={action === 'cancel'} notice={notice} busy={busy} onClose={props.onClose}
      onSubmit={() => void send(action, { reason })}
    >
      <Reason value={reason} onChange={setReason} />
    </ActionForm>
  );
}

export function CheckPanel({ held, reload }: ActionProps) {
  const t = useTranslations('prepaid');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [result, setResult] = useState<CheckAnswer['problems'] | null>(null);
  const [busy, setBusy] = useState(false);

  async function check() {
    setBusy(true);
    try {
      const { data } = await api.post<CheckAnswer>(`/prepaid/${held.id}/check`);
      setResult(data.problems);
      await reload();
    } catch (err) {
      toast.error(apiError(err, tc('loadFailed')));
    }
    setBusy(false);
  }

  return (
    <div className="space-y-2 rounded-xl border border-border p-3.5 text-sm">
      <p className="text-muted-foreground">{t('checkEffect')}</p>
      <div role="status">
        {result && !result.length && <p className="font-medium">{t('checkOk')}</p>}
        {result?.map((problem, index) => (
          <p key={index} className="font-medium text-destructive">{problem.problem === 'cancelled_item' ? t('checkCancelled') : t('checkBelow')}</p>
        ))}
      </div>
      <Button className="w-full" disabled={busy} onClick={() => void check()}>{t('check')}</Button>
    </div>
  );
}
