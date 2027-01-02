import type { LiveTopic } from '@shared/live';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLive } from '@/hooks/useLive';
import api from '@/lib/api';

/**
 * Reads `url` (nothing while it is null) and again when one of the topics changes. What is on screen stays while it
 * is read again; `last` also stays when the address changes, and `data` does not.
 */
export function useLiveGet<T>(url: string | null, topics: LiveTopic[] = ['visits']) {
  const [answer, setAnswer] = useState<{ url: string; data: T } | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    if (!url) return;
    const id = ++latest.current;
    try {
      const { data } = await api.get<T>(url);
      if (id !== latest.current) return;
      setAnswer({ url, data });
      setFailedUrl(null);
    } catch {
      if (id === latest.current) setFailedUrl(url);
    }
  }, [url]);

  useEffect(() => {
    void load();
    return () => { latest.current += 1; };
  }, [load]);
  useLive(topics, () => void load());

  return {
    data: answer && answer.url === url ? answer.data : null,
    last: answer?.data ?? null,
    failed: !!url && failedUrl === url,
    reload: load,
  };
}
