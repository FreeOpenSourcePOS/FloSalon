'use client';

import { useEffect, useState } from 'react';
import api from '@/lib/api';
import { toE164 } from '@/lib/phone';
import { useAuthStore } from '@/store/auth';

/** The card that has this number, once it is typed in full; else null. */
export function useClientByPhone(phone: string): string | null {
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const number = toE164(phone, country);
  const [found, setFound] = useState<{ number: string; id: string | null } | null>(null);
  useEffect(() => {
    if (!number) return;
    let current = true;
    const timer = setTimeout(() => {
      api.get('/crm/lookup', { params: { phone: number } })
        .then(({ data }) => { if (current) setFound({ number, id: data.customer?.id ?? null }); })
        .catch(() => {});
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [number]);
  return found && found.number === number ? found.id : null;
}
