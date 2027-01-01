'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { toE164 } from '@/lib/phone';
import type { Customer } from '@/lib/types';
import { useAuthStore } from '@/store/auth';
import { PhoneInput } from '@/components/PhoneInput';

/** A client found by phone number; `onPick` hears null while there is none. */
export function ClientPicker({ id, label, onPick }: { id: string; label: string; onPick: (client: Customer | null) => void }) {
  const t = useTranslations('sell');
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const [phone, setPhone] = useState('');
  const [found, setFound] = useState<{ phone: string; client: Customer | null } | null>(null);
  const e164 = toE164(phone, country);
  const here = e164 && found?.phone === e164 ? found : null;

  useEffect(() => {
    if (!e164) return;
    let current = true;
    api.get('/crm/lookup', { params: { phone: e164 } })
      .then(({ data }) => { if (current) setFound({ phone: e164, client: data.customer }); })
      .catch(() => {});
    return () => { current = false; };
  }, [e164]);

  function type(next: string) {
    setPhone(next);
    onPick(null);
  }
  // Told once the answer is in, not while typing.
  const client = here?.client ?? null;
  useEffect(() => {
    if (client) onPick(client);
    // `onPick` is new on every render of the caller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client?.id]);

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">{label}</label>
      <PhoneInput id={id} value={phone} onChange={type} defaultCountry={country} />
      <p aria-live="polite" className="text-xs text-muted-foreground">{here && (here.client ? here.client.name : t('noClient'))}</p>
    </div>
  );
}
