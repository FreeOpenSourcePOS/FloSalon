'use client';

/** The client: typing a name or phone offers those already known; anything else is a new client. */
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { PhoneInput } from '@/components/PhoneInput';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import api from '@/lib/api';
import { toE164 } from '@/lib/phone';
import type { ClientRecord, Customer } from '@/lib/types';
import { useAuthStore } from '@/store/auth';
import type { FormState } from './formState';

type Client = FormState['client'];

export function ClientFields({ client, record, onChange }: {
  client: Client;
  record: ClientRecord | null;
  onChange: (client: Client) => void;
}) {
  const t = useTranslations('calendar');
  const tc = useTranslations('common');
  const tp = useTranslations('pos');
  const tn = useTranslations('nav');
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const [found, setFound] = useState<{ q: string; matches: Customer[] }>({ q: '', matches: [] });
  const q = client.id ? '' : toE164(client.phone, country) ?? client.name.trim();

  useEffect(() => {
    if (q.length < 2) return;
    let current = true;
    const timer = setTimeout(() => {
      api.get('/customers-search', { params: { q } })
        .then(({ data }) => { if (current) setFound({ q, matches: data.slice(0, 5) }); })
        .catch(() => {});
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [q]);
  const matches = q.length >= 2 ? found.matches : [];

  return (
    <div className="space-y-3">
      {client.id ? (
        <div className="flex items-center gap-3 rounded-xl bg-secondary p-3 text-sm">
          <Avatar name={client.name} className="size-9 text-xs" />
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{client.name}</div>
            {client.phone && <bdi dir="ltr" className="text-muted-foreground">{client.phone}</bdi>}
          </div>
          <Button type="button" variant="outline" size="sm" aria-label={`${tc('remove')}: ${client.name}`} onClick={() => onChange({ id: null, name: '', phone: '', notes: null })}>
            {tc('remove')}
          </Button>
        </div>
      ) : (
        <>
          <Field label={tp('customerName')} htmlFor="booking_name">
            <Input id="booking_name" value={client.name} maxLength={200} autoComplete="off" autoFocus required onChange={(e) => onChange({ ...client, name: e.target.value })} />
          </Field>
          <Field label={tp('customerPhone')} htmlFor="booking_phone">
            <PhoneInput id="booking_phone" value={client.phone} onChange={(phone) => onChange({ ...client, phone })} defaultCountry={country} />
          </Field>
          {matches.length > 0 && (
            <div role="group" aria-label={tn('customers')} className="divide-y divide-border overflow-hidden rounded-xl border border-border">
              {matches.map((customer) => (
                <button
                  key={customer.id}
                  type="button"
                  onClick={() => onChange({ id: customer.id, name: customer.name, phone: customer.phone ?? '', notes: customer.notes ?? null })}
                  className="flex w-full justify-between gap-3 px-3.5 py-2.5 text-start text-sm outline-none transition-colors hover:bg-secondary focus-visible:bg-secondary"
                >
                  <span className="truncate">{customer.name}</span>
                  <bdi dir="ltr" className="text-muted-foreground">{customer.phone}</bdi>
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {client.notes && <p className="whitespace-pre-wrap rounded-xl bg-secondary px-3 py-2 text-xs">{client.notes}</p>}
      {record && (record.no_shows > 0 || record.late_cancels > 0) && (
        <p className="text-xs text-muted-foreground">
          {[record.no_shows > 0 && t('noShows', { count: record.no_shows }), record.late_cancels > 0 && t('lateCancels', { count: record.late_cancels })]
            .filter(Boolean).join(' · ')}
        </p>
      )}
    </div>
  );
}
