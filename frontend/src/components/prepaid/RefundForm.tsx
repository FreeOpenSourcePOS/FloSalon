'use client';

/** Money back for what is unused, as a credit note on the sale bill. Worked out as the server does. */
import { REFUND_REASONS } from '@shared/money-types';
import { refundTotal, type Refundable } from '@shared/refund-math';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { REASON_KEYS } from '@/components/refunds/RefundDialog';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Notice } from '@/components/ui/notice';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Approver, RefundReason } from '@/lib/types';
import { requestId } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { ActionForm, useAction, type ActionProps } from './ActionForm';

export function RefundForm(props: ActionProps) {
  const t = useTranslations('prepaid');
  const tr = useTranslations('refunds');
  const tm = useTranslations('payment');
  const trc = useTranslations('receipt');
  const tp = useTranslations('payments');
  const tc = useTranslations('common');
  const { held } = props;
  const { money, moneyStep } = useFormat();
  const country = useAuthStore((state) => state.tenant?.country);
  const owner = useAuthStore((state) => state.user?.role) === 'owner';
  const [data, setData] = useState<Refundable | null>(null);
  const [failed, setFailed] = useState(false);
  const [fee, setFee] = useState('');
  /** Only the owner, for a membership: more than the unused sessions are worth. */
  const [typedAmount, setTypedAmount] = useState('');
  const [typedBack, setTypedBack] = useState<Record<string, string> | null>(null);
  const [reason, setReason] = useState<RefundReason | ''>('');
  const [note, setNote] = useState('');
  const [approvers, setApprovers] = useState<Approver[] | null>(null);
  const [approverId, setApproverId] = useState('');
  const [pin, setPin] = useState('');
  const [wrongPin, setWrongPin] = useState(false);
  const request = useRef(requestId());

  const load = useCallback(async () => {
    try {
      setData((await api.get(`/refunds/refundable/${held.sale_bill_id}`)).data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [held.sale_bill_id]);
  useEffect(() => { void load(); }, [load]);
  const { busy, send, notice } = useAction({ ...props, reload: async () => { await Promise.all([props.reload(), load()]); } });

  if (failed) {
    return (
      <p role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
        {tc('loadFailed')}
        <Button variant="outline" size="sm" onClick={() => void load()}>{tp('retry')}</Button>
      </p>
    );
  }
  if (!data) return <Skeleton className="h-40 rounded-xl" />;

  // In whole minor units, as on the server.
  const factor = Math.round(1 / Number(moneyStep));
  const units = (value: number | string) => Math.round(Number(value) * factor);
  const line = data.lines.find((one) => one.order_item_id === held.sale_order_item_id);
  const leftOf = (one: Refundable['lines'][number]) => one.prepaid_left ?? one.left;
  const unused = units(held.balance.amount);
  const kept = units(fee || 0);
  const mayRaise = owner && held.kind === 'membership';
  const amount = mayRaise && typedAmount !== '' ? units(typedAmount) : Math.max(0, unused - kept);
  const due = line && amount > 0 ? refundTotal({
    sum: Math.min(amount, units(leftOf(line))), billLeft: units(data.left),
    empties: data.lines.every((one) => units(leftOf(one)) === (one === line ? amount : 0)), step: data.whole_units ? factor : 1,
  }) : 0;

  const methods = [...new Set([...data.methods.map((row) => row.method), 'cash', 'card', ...(country === 'IN' ? ['upi'] : [])])];
  const paidLeft = (method: string) => data.methods.find((row) => row.method === method)?.left ?? 0;
  const automatic: Record<string, string> = {};
  let rest = due;
  for (const row of data.methods) {
    const share = Math.min(rest, units(row.left));
    if (share > 0) automatic[row.method] = String(share / factor);
    rest -= share;
  }
  const back = typedBack ?? automatic;
  const unbalanced = due > 0 && methods.reduce((sum, method) => sum + units(back[method] || 0), 0) !== due;
  const notMoney = (method: string) => method === 'wallet' || method === 'prepaid_voucher' || method === 'prepaid_package';
  const methodName = (method: string) => {
    if (method === 'cash' || method === 'card' || method === 'wallet') return tm(method);
    if (method === 'prepaid_voucher') return trc('giftVoucher');
    if (method === 'prepaid_package') return trc('dayPackage');
    if (method === 'upi') return 'UPI';
    return method === 'unknown' ? tp('other') : method;
  };

  const submit = () => void send('refund', {
    fee: kept / factor,
    back: methods.filter((method) => units(back[method] || 0) > 0).map((method) => ({ method, amount: Number(back[method]) })),
    reason, note, client_request_id: request.current,
    ...(approvers && approverId ? { approval: { approver_id: approverId, pin } } : {}),
  }, (answer) => {
    if (answer?.code === 'approval_needed') {
      const able = answer.approvers ?? [];
      setApprovers(able);
      if (!able.some((person) => person.id === approverId && person.has_pin)) setApproverId(able.find((person) => person.has_pin)?.id ?? '');
      setPin('');
      return true;
    }
    if (answer?.code === 'wrong_pin') {
      setWrongPin(true);
      setPin('');
      return true;
    }
    return false;
  });

  return (
    <ActionForm
      title={t('refund')} effect={due > 0 ? t('refundEffect', { amount: money(due / factor) }) : t('nothingToRefund')}
      destructive notice={notice} busy={busy} blocked={due <= 0 || unbalanced || kept > unused} onClose={props.onClose} onSubmit={submit}
    >
      {!data.tax_adjustable && <Notice role="status"><span className="min-w-0 flex-1">{tr('taxLate')}</span></Notice>}
      <p className="flex justify-between gap-3 text-sm"><span>{t('unused')}</span><span className="tabular-nums">{money(held.balance.amount)}</span></p>
      <Field label={t('fee')} htmlFor="prepaid_fee">
        <Input
          id="prepaid_fee" type="number" inputMode="decimal" min={0} step={moneyStep} autoFocus placeholder="0" className="text-end tabular-nums"
          value={fee} onChange={(e) => { setFee(e.target.value); setTypedBack(null); }}
          problem={kept > unused ? t('feeTooHigh') : undefined} early
        />
      </Field>
      {mayRaise && line && (
        <Field label={t('refundAmount')} htmlFor="prepaid_refund_amount">
          <Input
            id="prepaid_refund_amount" type="number" inputMode="decimal" min={0} max={leftOf(line)} step={moneyStep} className="text-end tabular-nums"
            placeholder={String(Math.max(0, unused - kept) / factor)} value={typedAmount}
            onChange={(e) => { setTypedAmount(e.target.value); setTypedBack(null); }}
          />
        </Field>
      )}
      {due > 0 && (
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium">{tr('moneyBack')}</legend>
          <div className="grid grid-cols-2 gap-3">
            {methods.filter((method) => !notMoney(method) || paidLeft(method) > 0).map((method) => (
              <Field key={method} label={methodName(method)} htmlFor={`prepaid_back_${method}`} hint={paidLeft(method) > 0 ? tr('paid', { amount: money(paidLeft(method)) }) : undefined}>
                <Input
                  id={`prepaid_back_${method}`} type="number" min={0} step={moneyStep} className="text-end tabular-nums"
                  max={notMoney(method) ? paidLeft(method) : undefined}
                  value={back[method] ?? ''} onChange={(e) => setTypedBack({ ...back, [method]: e.target.value })}
                />
              </Field>
            ))}
          </div>
          {unbalanced && <p role="alert" className="mt-1 text-xs font-medium text-destructive">{tr('mustAddUp', { amount: money(due / factor) })}</p>}
        </fieldset>
      )}
      <Field label={tp('reason')} htmlFor="prepaid_refund_reason">
        <Select id="prepaid_refund_reason" value={reason} onChange={(e) => setReason(e.target.value as RefundReason)} required>
          <option value="" disabled>{tr('chooseReason')}</option>
          {REFUND_REASONS.map((value) => <option key={value} value={value}>{value === 'other' ? tp('other') : tr(REASON_KEYS[value])}</option>)}
        </Select>
      </Field>
      <Field label={tr('note')} htmlFor="prepaid_note">
        <Input id="prepaid_note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} required={reason === 'other'} />
      </Field>
      {approvers && (
        <div className="space-y-2 rounded-xl border border-border p-3">
          <p role="status" className="text-sm font-medium">{tr('needsApproval')}</p>
          <div className="flex flex-wrap items-start gap-3">
            <Field label={tr('approver')} htmlFor="prepaid_approver" className="flex-1">
              <Select id="prepaid_approver" value={approverId} onChange={(e) => { setApproverId(e.target.value); setPin(''); setWrongPin(false); }} required>
                {approvers.map((person) => <option key={person.id} value={person.id} disabled={!person.has_pin}>{person.name}</option>)}
              </Select>
            </Field>
            <Field label={tr('pin')} htmlFor="prepaid_pin" className="w-32">
              <Input
                id="prepaid_pin" type="password" inputMode="numeric" autoComplete="off" pattern="\d{4,8}" maxLength={8} required
                value={pin} onChange={(e) => { setPin(e.target.value); setWrongPin(false); }}
              />
            </Field>
          </div>
          {wrongPin && <p role="alert" className="text-xs font-medium text-destructive">{tr('wrongPin')}</p>}
          {!approvers.some((person) => person.has_pin) && <p role="alert" className="text-xs font-medium text-destructive">{tr('noPin')}</p>}
        </div>
      )}
    </ActionForm>
  );
}
