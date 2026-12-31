/** Asks what saving would meet, once typing has stopped. */
import { useEffect, useState } from 'react';
import { localOf } from '@shared/calendar';
import { useApiError } from '@/hooks/useApiError';
import api from '@/lib/api';
import type { ClientRecord } from '@/lib/types';
import type { PlacedClash } from './api';

const WAIT_MS = 500;

export interface CheckedLine {
  price: number;
  staff_id: string | null;
  resource_id: string | null;
  local_start: string | null;
  ends_at: string | null;
  local_end: string | null;
  nobody_free: boolean;
  free_people: { id: string; name: string }[];
}

export interface Checked {
  clashes: PlacedClash[];
  in_past: boolean;
  lines: CheckedLine[];
  next_free: string[];
  client_record: ClientRecord | null;
}

/** `body` is null while there is nothing to check yet. */
export function useCheck(body: object | null, timezone: string) {
  const apiError = useApiError();
  const key = body ? JSON.stringify(body) : '';
  const [answer, setAnswer] = useState<{ key: string; result: Checked | null; error: string }>({ key: '', result: null, error: '' });

  useEffect(() => {
    if (!key) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const { data } = await api.post<Checked>('/appointments/check', JSON.parse(key));
        const lines = data.lines.map((line) => ({ ...line, local_end: line.ends_at && localOf(Date.parse(line.ends_at), timezone) }));
        if (current) setAnswer({ key, result: { ...data, lines }, error: '' });
      } catch (err) {
        if (current) setAnswer({ key, result: null, error: apiError(err, '') });
      }
    }, WAIT_MS);
    return () => { current = false; clearTimeout(timer); };
  }, [key, timezone, apiError]);

  // The last answer stays in view while the next is on its way, so that nothing jumps.
  return { result: key ? answer.result : null, error: key === answer.key ? answer.error : '', waiting: !!key && key !== answer.key };
}
