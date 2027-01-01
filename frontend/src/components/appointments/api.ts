/** What the calendar asks of the API, and what it can be told in return. */
import axios from 'axios';
import { useCallback } from 'react';
import { useTranslations } from 'use-intl';
import type { PatchTestRefusal, PatchTestSkip } from '@shared/client-types';
import type { Clash } from '@shared/scheduling-types';
import { useApiError } from '@/hooks/useApiError';
import type { Visit } from '@/lib/types';

/** A clash with the place its line has in the request. */
export type PlacedClash = Clash & { index: number };

/** Books over clashes: a warning with the first, an override with the second. */
export interface Accept {
  book_anyway?: true;
  override?: { reason: string };
  /** Starts a service without a patch test that holds. */
  patch_test?: PatchTestSkip;
}

export type Problem =
  | { code: 'clash'; clashes: PlacedClash[] }
  | { code: 'stale'; current: Visit }
  | { code: 'needs_person'; free_people: { id: string; name: string }[] }
  | { code: 'nobody_free' }
  | { code: 'waitlist_taken' }
  | PatchTestRefusal;

/** A refusal the screen can answer, or null for any other failure. */
export function problemOf(error: unknown): Problem | null {
  if (!axios.isAxiosError(error) || error.response?.status !== 409) return null;
  const data = error.response.data as Problem | undefined;
  return data?.code ? data : null;
}

/** The words for a failed save that has no screen of its own. */
export function useFailure() {
  const t = useTranslations('calendar');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const td = useTranslations('daily');
  return useCallback((error: unknown) => {
    const problem = problemOf(error);
    if (problem?.code === 'stale') return t('changedElsewhere');
    if (problem?.code === 'nobody_free') return t('nobodyFree');
    if (problem?.code === 'waitlist_taken') return td('taken');
    return apiError(error, tc('saveFailed'));
  }, [t, tc, td, apiError]);
}
