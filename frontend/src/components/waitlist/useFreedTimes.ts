import { useCallback, useEffect, useRef, useState } from 'react';
import type { WaitlistEntry } from '@shared/daily-types';
import api from '@/lib/api';
import type { Visit } from '@/lib/types';
import { freedTimes } from './booking';

/** Who waits for a time that a change on this screen gave back. A question that fails says nothing. */
export function useFreedTimes(canManage: boolean) {
  const [ids, setIds] = useState<string[]>([]);
  const latest = useRef(0);
  useEffect(() => () => { latest.current += 1; }, []);

  const check = useCallback((before: Visit, after: Visit) => {
    const times = canManage ? freedTimes(before, after) : [];
    if (!times.length) {
      // Moved without giving a free time back, it may now take the one that was offered.
      if (before.starts_at !== after.starts_at) {
        latest.current += 1;
        setIds([]);
      }
      return;
    }
    const asked = ++latest.current;
    void Promise.all(times.map((params) => api.get<{ entries: WaitlistEntry[] }>('/waitlist/matches', { params })))
      .then((answers) => {
        if (asked !== latest.current) return;
        setIds([...new Set(answers.flatMap(({ data }) => data.entries.map((entry) => entry.id)))]);
      })
      .catch(() => {});
  }, [canManage]);

  const dismiss = useCallback(() => setIds([]), []);
  return { ids, check, dismiss };
}
