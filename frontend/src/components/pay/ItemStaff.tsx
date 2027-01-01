'use client';

import type { Share, TicketStaff } from '@shared/pay';
import { UserRound } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';

/** Who did each item of a ticket. Fetched again when `version` changes, as when the ticket was reloaded. */
export function useTicketStaff(orderId: number | undefined, version: unknown) {
  const [data, setData] = useState<(TicketStaff & { orderId: number }) | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    if (!orderId) return;
    try {
      const { data: staff } = await api.get<TicketStaff>(`/pay/orders/${orderId}/staff`);
      setData({ ...staff, orderId });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [orderId]);
  useEffect(() => { void load(); }, [load, version]);

  return { staff: data && data.orderId === orderId ? data : null, failed, load };
}

/** The names on one item, with the form to change them while the ticket is unpaid. */
export function ItemStaff({ itemId, itemName, staff, editable, onSaved }: {
  itemId: number; itemName: string; staff: TicketStaff; editable: boolean; onSaved: () => Promise<unknown>;
}) {
  const t = useTranslations('pay');
  const [editing, setEditing] = useState(false);
  const shares = staff.items.find((item) => item.order_item_id === itemId)?.shares ?? [];
  const names = shares.map((row) => {
    const name = staff.people.find((person) => person.id === row.staff_id)?.name ?? '—';
    return shares.length > 1 ? `${name} ${row.share}%` : name;
  }).join(' · ') || t('nobodyNamed');

  if (editing) return <StaffForm itemId={itemId} staff={staff} shares={shares} onClose={() => setEditing(false)} onSaved={onSaved} />;
  if (!editable) return <p className="text-xs text-muted-foreground">{names}</p>;
  return (
    <button
      type="button"
      aria-label={`${t('whoDid')}: ${itemName}, ${names}`}
      onClick={() => setEditing(true)}
      className="flex items-center gap-1 rounded text-xs text-muted-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      <UserRound aria-hidden="true" className="size-3" /> {names}
    </button>
  );
}

function StaffForm({ itemId, staff, shares, onClose, onSaved }: {
  itemId: number; staff: TicketStaff; shares: Share[]; onClose: () => void; onSaved: () => Promise<unknown>;
}) {
  const t = useTranslations('pay');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [first, setFirst] = useState(shares[0]?.staff_id ?? '');
  const [second, setSecond] = useState(shares[1]?.staff_id ?? '');
  const [share, setShare] = useState(String(shares[1] ? shares[0].share : 50));
  const [busy, setBusy] = useState(false);
  const two = !!first && !!second && first !== second;
  const value = Number(share);
  const invalid = two && !(value > 0 && value < 100);
  // Someone who left is offered only where they are already named.
  const people = staff.people.filter((person) => person.is_active || shares.some((row) => row.staff_id === person.id));

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const named = !first ? [] : two
      ? [{ staff_id: first, share: value }, { staff_id: second, share: Math.round((100 - value) * 100) / 100 }]
      : [{ staff_id: first, share: 100 }];
    try {
      await api.put(`/pay/items/${itemId}/staff`, { staff: named });
      toast.success(tc('saved'));
      await onSaved();
      onClose();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="mt-2 space-y-3 rounded-xl bg-secondary p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('person')} htmlFor={`staff_${itemId}`}>
          <Select id={`staff_${itemId}`} autoFocus value={first} onChange={(e) => setFirst(e.target.value)}>
            <option value="">{t('nobodyNamed')}</option>
            {people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </Select>
        </Field>
        <Field label={t('secondPerson')} htmlFor={`staff2_${itemId}`}>
          <Select id={`staff2_${itemId}`} value={second} disabled={!first} onChange={(e) => setSecond(e.target.value)}>
            <option value="">—</option>
            {people.filter((person) => person.id !== first).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </Select>
        </Field>
      </div>
      {two && (
        <Field label={t('firstShare')} htmlFor={`share_${itemId}`}>
          <Input id={`share_${itemId}`} type="number" inputMode="decimal" min={1} max={99} step="any" required value={share}
            onChange={(e) => setShare(e.target.value)} />
        </Field>
      )}
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" className="flex-1" onClick={onClose}>{tc('back')}</Button>
        <Button type="submit" size="sm" className="flex-1" disabled={busy || invalid}>{tc('save')}</Button>
      </div>
    </form>
  );
}
