'use client';

import axios from 'axios';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { quantityAmount, refundTotal, type Refundable } from '@shared/refund-math';
import { REFUND_REASONS } from '@shared/money-types';
import { PACKAGE_METHOD, VOUCHER_METHOD } from '@shared/prepaid-types';
import { useMethodName } from '@/components/tickets/useMethodName';
import { useSellError } from '@/components/tickets/useSellError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Approver, Bill, RefundReason } from '@/lib/types';
import { requestId } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { Button } from '@/components/ui/button';
import { Check, Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Notice } from '@/components/ui/notice';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

export const REASON_KEYS = {
  not_satisfied: 'reasonNotSatisfied', wrong_entry: 'reasonWrongEntry',
  product_returned: 'reasonProductReturned', double_charge: 'reasonDoubleCharge',
} as const;

interface Choice {
  quantity: string;
  /** Null while the amount follows the quantity. */
  amount: string | null;
  restock: boolean;
}

export function RefundDialog({ bill, onClose, onSaved }: { bill: Bill; onClose: () => void; onSaved: () => Promise<void> }) {
  const t = useTranslations('refunds');
  const tp = useTranslations('payments');
  const tc = useTranslations('common');
  const [data, setData] = useState<Refundable | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      setData((await api.get(`/refunds/refundable/${bill.id}`)).data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [bill.id]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Modal open onClose={onClose} title={t('title', { number: bill.bill_number })} className="max-w-xl">
      {failed ? (
        <p role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
          {tc('loadFailed')}
          <Button variant="outline" size="sm" onClick={() => void load()}>{tp('retry')}</Button>
        </p>
      ) : !data ? (
        <div className="space-y-3"><Skeleton className="h-24 rounded-xl" /><Skeleton className="h-9 rounded-xl" /></div>
      ) : data.left <= 0 ? (
        <p className="text-sm text-muted-foreground">{t('nothingLeft')}</p>
      ) : (
        <RefundForm data={data} onClose={onClose} onSaved={onSaved} onStale={load} />
      )}
    </Modal>
  );
}

function RefundForm({ data, onClose, onSaved, onStale }: {
  data: Refundable; onClose: () => void; onSaved: () => Promise<void>; onStale: () => Promise<void>;
}) {
  const t = useTranslations('refunds');
  const tp = useTranslations('payments');
  const tc = useTranslations('common');
  const ts = useTranslations('sell.refund');
  const apiError = useSellError();
  const methodName = useMethodName();
  const { money, number, moneyStep } = useFormat();
  const country = useAuthStore((state) => state.tenant?.country);
  const [chosen, setChosen] = useState<Record<number, Choice>>({});
  /** Null while the money goes back the way it came. */
  const [typedBack, setTypedBack] = useState<Record<string, string> | null>(null);
  const [returnTip, setReturnTip] = useState(false);
  const [reason, setReason] = useState<RefundReason | ''>('');
  const [note, setNote] = useState('');
  const [approvers, setApprovers] = useState<Approver[] | null>(null);
  const [approverId, setApproverId] = useState('');
  const [pin, setPin] = useState('');
  const [wrongPin, setWrongPin] = useState(false);
  const [busy, setBusy] = useState(false);
  // Sent again when the same refund is tried again, so it is made once.
  const request = useRef('');

  // Sums are in whole minor units, as on the server.
  const factor = Math.round(1 / Number(moneyStep));
  const units = (value: number | string) => Math.round(Number(value) * factor);
  const amountOf = (units_: number) => units_ / factor;

  const open = data.lines.filter((line) => line.left > 0);
  const defaultAmount = (line: Refundable['lines'][number], quantity: number) => amountOf(quantityAmount(
    { net: units(line.net), left: units(line.left), quantity: line.quantity, leftQuantity: line.left_quantity }, quantity,
  ));
  const lines = open.filter((line) => chosen[line.order_item_id]).map((line) => {
    const choice = chosen[line.order_item_id];
    const quantity = line.left_quantity > 0 ? Number(choice.quantity) : 0;
    const amount = choice.amount ?? String(defaultAmount(line, quantity));
    return { line, choice, quantity, amount, units: units(amount) };
  });
  const sum = lines.reduce((total, entry) => total + entry.units, 0);
  // Lines with nothing to refund here, each with why.
  const greyed = data.lines.filter((line) => line.prepaid || (line.session_used && line.net === 0));
  // A line that sells a package or voucher is still there, whatever the others take.
  const empties = !data.lines.some((line) => line.prepaid)
    && open.every((line) => units(line.left) === lines.find((entry) => entry.line === line)?.units);
  const total = lines.length ? refundTotal({ sum, billLeft: units(data.left), empties, step: data.whole_units ? factor : 1 }) : 0;

  /** What of a line money paid and can still take; more than this takes the whole line, and the session with it. */
  const moneyPart = (line: Refundable['lines'][number]) => Math.max(0, units(line.left) - units(line.package_paid ?? 0));
  const emptied = lines.filter((entry) => entry.line.package_paid && entry.units > moneyPart(entry.line));
  const partOfPackage = emptied.find((entry) => entry.units !== units(entry.line.left));
  // A package that paid the whole bill paid its rounding too.
  const onlyPackage = data.methods.every((row) => row.method === PACKAGE_METHOD || row.left <= 0);
  const fromPackage = !emptied.length ? 0 : Math.max(0, Math.min(
    total,
    units(data.methods.find((row) => row.method === PACKAGE_METHOD)?.left ?? 0),
    onlyPackage ? total : emptied.reduce((all, entry) => all + units(entry.line.package_paid!), 0),
  ));

  const methods = [...new Set([...data.methods.map((row) => row.method), 'cash', 'card', ...(country === 'IN' ? ['upi'] : [])])]
    .filter((method) => method !== PACKAGE_METHOD);
  const paidLeft = (method: string) => data.methods.find((row) => row.method === method)?.left ?? 0;
  const automatic: Record<string, string> = {};
  let rest = total - fromPackage;
  for (const row of data.methods) {
    if (row.method === PACKAGE_METHOD) continue;
    const share = Math.min(rest, units(row.left));
    if (share > 0) automatic[row.method] = String(amountOf(share));
    rest -= share;
  }
  const back = typedBack ?? automatic;
  const backTotal = methods.reduce((all, method) => all + units(back[method] || 0), fromPackage);
  const unbalanced = total > 0 && backTotal !== total;

  const change = (id: number, values: Partial<Choice>) => setChosen((all) => ({ ...all, [id]: { ...all[id], ...values } }));
  const everything = (line: Refundable['lines'][number]): Choice => ({ quantity: String(line.left_quantity), amount: null, restock: false });
  function toggle(line: Refundable['lines'][number], on: boolean) {
    setChosen((all) => {
      const next = { ...all };
      if (on) next[line.order_item_id] = everything(line);
      else delete next[line.order_item_id];
      return next;
    });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (total <= 0 || unbalanced || partOfPackage) return;
    setBusy(true);
    setWrongPin(false);
    request.current ||= requestId();
    try {
      const { data: saved } = await api.post('/refunds', {
        bill_id: data.bill.id,
        client_request_id: request.current,
        reason,
        note,
        return_tip: returnTip,
        lines: lines.map((entry) => ({
          order_item_id: entry.line.order_item_id, quantity: entry.quantity, amount: Number(entry.amount),
          restock: entry.choice.restock,
        })),
        back: [
          ...methods.filter((method) => units(back[method] || 0) > 0).map((method) => ({ method, amount: Number(back[method]) })),
          ...(fromPackage > 0 ? [{ method: PACKAGE_METHOD, amount: amountOf(fromPackage) }] : []),
        ],
        ...(approvers && approverId ? { approval: { approver_id: approverId, pin } } : {}),
      });
      toast.success(t('saved', { number: saved.refund.number }));
      if (saved.stock_skipped.length) toast(t('notRestocked', { names: saved.stock_skipped.join(', ') }), { duration: 10_000 });
      await onSaved();
    } catch (err) {
      const answer = axios.isAxiosError(err) ? err.response : undefined;
      if (answer?.data?.code === 'approval_needed') {
        const able: Approver[] = answer.data.approvers;
        setApprovers(able);
        if (!able.some((person) => person.id === approverId && person.has_pin)) setApproverId(able.find((person) => person.has_pin)?.id ?? '');
        setPin('');
      } else if (answer?.data?.code === 'wrong_pin') {
        setWrongPin(true);
        setPin('');
      } else {
        toast.error(apiError(err, tc('saveFailed')));
        // What is left has changed since the dialog opened.
        if (answer?.status === 409) await onStale();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      {data.client_name && <p className="text-sm font-medium">{data.client_name}</p>}
      {!data.tax_adjustable && <Notice role="status"><span className="min-w-0 flex-1">{t('taxLate')}</span></Notice>}

      <fieldset className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <legend className="float-start text-sm font-medium">{t('what')}</legend>
          <Button type="button" variant="ghost" size="sm" onClick={() => { setChosen(Object.fromEntries(open.map((line) => [line.order_item_id, everything(line)]))); setTypedBack(null); }}>
            {t('wholeBill')}
          </Button>
        </div>
        <ul className="clear-both divide-y divide-border rounded-xl border border-border">
          {open.map((line) => {
            const entry = lines.find((item) => item.line === line);
            const id = line.order_item_id;
            return (
              <li key={id} className="space-y-2 px-4 py-2.5">
                <div className="flex items-start justify-between gap-3">
                  <Check id={`refund_line_${id}`} label={line.name} checked={!!entry} onChange={(on) => toggle(line, on)} />
                  <span className="text-sm tabular-nums text-muted-foreground">{money(line.left)}</span>
                </div>
                {entry && line.package_paid && (
                  <p role={partOfPackage === entry ? 'alert' : undefined}
                    className={`ps-6 text-xs ${partOfPackage === entry ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>
                    {partOfPackage === entry ? ts('partLine', { amount: money(amountOf(moneyPart(line))) }) : ts('sessionBack')}
                  </p>
                )}
                {entry && (
                  <div className="flex flex-wrap items-start gap-3 ps-6">
                    {line.left_quantity > 0 && line.quantity > 1 && (
                      <Field label={t('quantityOf', { count: number(line.left_quantity) })} htmlFor={`refund_quantity_${id}`} className="w-28">
                        <Input
                          id={`refund_quantity_${id}`} type="number" min={1} max={line.left_quantity} step={1} required
                          value={entry.choice.quantity} onChange={(e) => change(id, { quantity: e.target.value, amount: null })}
                        />
                      </Field>
                    )}
                    <Field label={t('amount')} htmlFor={`refund_amount_${id}`} className="w-36">
                      <Input
                        id={`refund_amount_${id}`} type="number" min={moneyStep} max={line.left} step={moneyStep} required
                        className="text-end tabular-nums" value={entry.amount} onChange={(e) => change(id, { amount: e.target.value })}
                      />
                    </Field>
                    {line.stocked && line.left_quantity > 0 && (
                      <div className="pt-7">
                        <Check id={`refund_restock_${id}`} label={t('restock')} checked={entry.choice.restock} onChange={(restock) => change(id, { restock })} />
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
          {greyed.map((line) => (
            <li key={line.order_item_id} className="px-4 py-2.5 text-sm text-muted-foreground">
              <span className="font-medium">{line.name}</span>
              <span className="block text-xs">{ts(line.prepaid ? 'fromPackage' : 'sessionKept')}</span>
            </li>
          ))}
        </ul>
      </fieldset>

      {total > 0 && (
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">{t('moneyBack')}</legend>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {methods.map((method) => (
              <Field key={method} label={methodName(method)} htmlFor={`refund_back_${method}`}
                hint={paidLeft(method) <= 0 ? undefined : method === VOUCHER_METHOD
                  ? `${ts('sameVoucher')} ${t('paid', { amount: money(paidLeft(method)) })}` : t('paid', { amount: money(paidLeft(method)) })}>
                <Input
                  id={`refund_back_${method}`} type="number" min={0} step={moneyStep} className="text-end tabular-nums"
                  // Points and vouchers go back only as themselves.
                  max={method === 'wallet' || method === VOUCHER_METHOD ? paidLeft(method) : undefined}
                  value={back[method] ?? ''} onChange={(e) => setTypedBack({ ...back, [method]: e.target.value })}
                />
              </Field>
            ))}
          </div>
          {fromPackage > 0 && <p className="mt-2 text-sm tabular-nums">{ts('backToPackage', { amount: money(amountOf(fromPackage)) })}</p>}
          {unbalanced && <p role="alert" className="mt-1 text-xs font-medium text-destructive">{t('mustAddUp', { amount: money(amountOf(total)) })}</p>}
        </fieldset>
      )}

      {data.tip > 0 && <Check id="refund_tip" label={t('returnTip', { amount: money(data.tip) })} checked={returnTip} onChange={setReturnTip} />}

      <Field label={tp('reason')} htmlFor="refund_reason">
        <Select id="refund_reason" value={reason} onChange={(e) => setReason(e.target.value as RefundReason)} required>
          <option value="" disabled>{t('chooseReason')}</option>
          {REFUND_REASONS.map((value) => <option key={value} value={value}>{value === 'other' ? tp('other') : t(REASON_KEYS[value])}</option>)}
        </Select>
      </Field>
      <Field label={t('note')} htmlFor="refund_note">
        <Input id="refund_note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} required={reason === 'other'} />
      </Field>

      {approvers && (
        <div className="space-y-2 rounded-xl border border-border p-3">
          <p role="status" className="text-sm font-medium">{t('needsApproval')}</p>
          <div className="flex flex-wrap items-start gap-3">
            <Field label={t('approver')} htmlFor="refund_approver" className="flex-1">
              <Select id="refund_approver" value={approverId} onChange={(e) => { setApproverId(e.target.value); setPin(''); setWrongPin(false); }} required>
                {approvers.map((person) => <option key={person.id} value={person.id} disabled={!person.has_pin}>{person.name}</option>)}
              </Select>
            </Field>
            <Field label={t('pin')} htmlFor="refund_pin" className="w-32">
              <Input
                id="refund_pin" type="password" inputMode="numeric" autoComplete="off" pattern="\d{4,8}" maxLength={8} required autoFocus
                value={pin} onChange={(e) => { setPin(e.target.value); setWrongPin(false); }}
              />
            </Field>
          </div>
          {wrongPin && <p role="alert" className="text-xs font-medium text-destructive">{t('wrongPin')}</p>}
          {!approvers.some((person) => person.has_pin) && <p role="alert" className="text-xs font-medium text-destructive">{t('noPin')}</p>}
        </div>
      )}

      <div className="flex gap-2">
        <Button type="button" variant="outline" className="flex-1" onClick={onClose}>{tc('back')}</Button>
        <Button type="submit" className="flex-1" disabled={busy || total <= 0 || unbalanced || !!partOfPackage}>{t('submit', { amount: money(amountOf(total)) })}</Button>
      </div>
    </form>
  );
}
