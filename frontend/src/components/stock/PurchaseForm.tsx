'use client';

import {
  STOCK_LIMITS, type PurchaseRequest, type StockItem, type StockList, type Supplier, type SupplierResponse,
} from '@shared/stock-types';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { LoadFailed } from '@/components/reminders/LoadFailed';
import { Button } from '@/components/ui/button';
import { DateInput } from '@/components/ui/date-input';
import { Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { useLiveGet } from '@/hooks/useLiveGet';
import api from '@/lib/api';
import { requestId } from '@/lib/utils';
import { ProductPicker } from './ProductPicker';
import { useAlive } from './shared';

interface Line { id: string; name: string; quantity: string; cost: string }

export function PurchaseForm({ suppliers, onSupplierAdded, onClose, onSaved }: {
  suppliers: Supplier[]; onSupplierAdded: () => Promise<void>; onClose: () => void; onSaved: () => void;
}) {
  const t = useTranslations('stock');
  const tc = useTranslations('common');
  const tv = useTranslations('calendar');
  const tb = useTranslations('board');
  const to = useTranslations('orders');
  const td = useTranslations('dashboard');
  const apiError = useApiError();
  const { money, moneyStep, roundMoney } = useFormat();
  const alive = useAlive();
  const products = useLiveGet<StockList>('/stock', ['stock']);
  const today = useLiveGet<{ today: string }>('/reports/today', ['stock']);
  // One for each opened form, so that pressing twice or trying again saves once.
  const [request] = useState(requestId);
  const [supplierId, setSupplierId] = useState('');
  const [newSupplier, setNewSupplier] = useState<{ name: string; phone: string } | null>(null);
  const [chosenDate, setDate] = useState<string | null>(null);
  const [invoice, setInvoice] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const day = chosenDate ?? today.data?.today ?? '';

  const lineTotal = (line: Line) => roundMoney(Number(line.quantity) * Number(line.cost));
  const total = roundMoney(lines.reduce((sum, line) => sum + lineTotal(line), 0));
  const change = (id: string, values: Partial<Line>) =>
    setLines((now) => now.map((line) => (line.id === id ? { ...line, ...values } : line)));

  function pick(product: StockItem) {
    if (lines.some((line) => line.id === product.id)) return document.getElementById(`purchase_quantity_${product.id}`)?.focus();
    if (lines.length >= STOCK_LIMITS.maxLines) return;
    setLines((now) => [...now, { id: product.id, name: product.name, quantity: '1', cost: String(product.cost) }]);
  }

  async function addSupplier() {
    if (!newSupplier?.name.trim() || adding) return;
    setAdding(true);
    try {
      const { data } = await api.post<SupplierResponse>('/stock/suppliers', {
        name: newSupplier.name.trim(), phone: newSupplier.phone.trim() || null,
      });
      await onSupplierAdded();
      if (!alive.current) return;
      setSupplierId(data.supplier.id);
      setNewSupplier(null);
      document.getElementById('purchase_supplier')?.focus();
    } catch (error) {
      toast.error(apiError(error, tc('saveFailed')));
    }
    if (alive.current) setAdding(false);
  }

  const onSupplierKey = (event: React.KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void addSupplier();
  };

  /** Enter goes to the next number: a purchase half typed in must not be saved by it. */
  const onLineKey = (event: React.KeyboardEvent<HTMLUListElement>) => {
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    const inputs = [...event.currentTarget.querySelectorAll('input')];
    inputs[inputs.indexOf(event.target) + 1]?.focus();
  };

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!lines.length) return;
    const body: PurchaseRequest = {
      client_request_id: request,
      supplier_id: supplierId || null,
      invoice_number: invoice.trim() || null,
      date: day,
      note: note.trim() || null,
      lines: lines.map((line) => ({ product_id: line.id, quantity: Number(line.quantity), unit_cost: Number(line.cost) })),
    };
    setBusy(true);
    try {
      await api.post('/stock/purchases', body);
      toast.success(tc('saved'));
      if (alive.current) onSaved();
    } catch (error) {
      toast.error(apiError(error, tc('saveFailed')));
      if (alive.current) setBusy(false);
    }
  }

  const close = () => {
    if (!lines.length || confirm(t('discard'))) onClose();
  };
  const listed = suppliers.filter((supplier) => supplier.is_active);

  return (
    <Modal open onClose={close} title={t('newPurchase')} className="max-w-3xl">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="min-w-0">
            <Field label={t('supplier')} htmlFor="purchase_supplier">
              <Select id="purchase_supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                <option value="">{t('noSupplier')}</option>
                {listed.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
              </Select>
            </Field>
            {!newSupplier && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setNewSupplier({ name: '', phone: '' })}>
                {t('addSupplier')}
              </Button>
            )}
          </div>
          <Field label={tv('date')} htmlFor="purchase_date">
            <DateInput
              id="purchase_date" className="w-full" required value={day} max={today.data?.today}
              onChange={(e) => setDate(e.target.value)} pickerLabel={td('openDatePicker')}
            />
          </Field>
          <Field label={t('invoice')} htmlFor="purchase_invoice">
            <Input id="purchase_invoice" dir="ltr" value={invoice} maxLength={STOCK_LIMITS.maxInvoiceNumber} onChange={(e) => setInvoice(e.target.value)} />
          </Field>
        </div>

        {newSupplier && (
          <div className="grid items-end gap-3 rounded-xl border border-border p-3 sm:grid-cols-[1fr_1fr_auto]">
            <Field label={t('supplierName')} htmlFor="supplier_name">
              <Input
                id="supplier_name" autoFocus value={newSupplier.name} maxLength={STOCK_LIMITS.maxName} onKeyDown={onSupplierKey}
                onChange={(e) => setNewSupplier({ ...newSupplier, name: e.target.value })}
              />
            </Field>
            <Field label={tc('phone')} htmlFor="supplier_phone">
              <Input
                id="supplier_phone" type="tel" dir="ltr" value={newSupplier.phone} maxLength={STOCK_LIMITS.maxPhone} onKeyDown={onSupplierKey}
                onChange={(e) => setNewSupplier({ ...newSupplier, phone: e.target.value })}
              />
            </Field>
            <div className="flex gap-2">
              <Button type="button" variant="outline" disabled={adding || !newSupplier.name.trim()} onClick={() => void addSupplier()}>{tc('add')}</Button>
              <Button type="button" variant="ghost" onClick={() => setNewSupplier(null)}>{tv('goBack')}</Button>
            </div>
          </div>
        )}

        {products.failed && !products.data && <LoadFailed onRetry={() => void products.reload()} />}
        <ProductPicker products={products.data?.products ?? []} onPick={pick} />

        {lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('needLine')}</p>
        ) : (
          <ul className="divide-y divide-border" onKeyDown={onLineKey}>
            {lines.map((line) => (
              <li key={line.id} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_6rem_8rem_7rem_auto]">
                <p className="col-span-full self-center font-medium sm:col-span-1">{line.name}</p>
                <Field label={tb('quantity')} htmlFor={`purchase_quantity_${line.id}`}>
                  <Input
                    id={`purchase_quantity_${line.id}`} type="number" inputMode="decimal" required autoFocus
                    min={0.001} step="0.001" max={STOCK_LIMITS.maxQuantity}
                    value={line.quantity} onChange={(e) => change(line.id, { quantity: e.target.value })}
                  />
                </Field>
                <Field label={t('costOne')} htmlFor={`purchase_cost_${line.id}`}>
                  <Input
                    id={`purchase_cost_${line.id}`} type="number" inputMode="decimal" required
                    min={0} step={moneyStep} max={STOCK_LIMITS.maxCost}
                    value={line.cost} onChange={(e) => change(line.id, { cost: e.target.value })}
                  />
                </Field>
                <p className="col-span-2 self-center text-end tabular-nums sm:col-span-1">
                  <span className="sr-only">{t('lineTotal')}: </span>{money(lineTotal(line))}
                </p>
                <IconButton
                  icon={Trash2} label={tc('remove')} name={line.name} destructive
                  onClick={() => setLines((now) => now.filter((other) => other.id !== line.id))}
                />
              </li>
            ))}
          </ul>
        )}

        <Field label={tv('note')} htmlFor="purchase_note">
          <Input id="purchase_note" value={note} maxLength={STOCK_LIMITS.maxNote} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <p className="flex justify-between gap-3 text-lg font-semibold">
          <span>{to('total')}</span>
          <span className="tabular-nums">{money(total)}</span>
        </p>
        <Button type="submit" size="lg" className="w-full" disabled={busy || !lines.length}>{tc('save')}</Button>
      </form>
    </Modal>
  );
}
