'use client';

/**
 * Allergy, health note and patch test warnings of a client (docs/design/repeat-visits.md 1). A warning never
 * stops anything, and shows nothing when there is nothing to say or without `health.view`.
 */
import axios from 'axios';
import { TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import type { ClientAlert, ClientAlertsAnswer, PatchTestWarning, PatchTestWarningState } from '@shared/client-types';
import { TONES } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { cn } from '@/lib/utils';
import { useCan } from '@/store/auth';

export interface ClientAlertsProps {
  customerId: string | null | undefined;
  /** The services to check patch tests for; without any, the allergy and health notes only. */
  serviceIds?: string[];
  /** The appointment's date, `YYYY-MM-DD`; today when left out. */
  date?: string;
  /** Small print, for a ticket or another narrow place. */
  compact?: boolean;
}

/** The amber box every warning about a client sits in. */
export function WarningBox({ compact, children }: { compact?: boolean; children: ReactNode }) {
  return (
    <div role="status" className={cn('flex items-start gap-2 rounded-xl', TONES.warning, compact ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2.5 text-sm')}>
      <TriangleAlert aria-hidden="true" className={cn('mt-0.5 shrink-0', compact ? 'size-3.5' : 'size-4')} />
      <div className="min-w-0 flex-1 space-y-0.5 break-words">{children}</div>
    </div>
  );
}

export function AlertLines({ alert }: { alert: ClientAlert }) {
  const t = useTranslations('clients');
  return (
    <>
      {alert.allergies && <p className="whitespace-pre-wrap font-semibold">{t('allergy', { text: alert.allergies })}</p>}
      {alert.health_notes && <p className="whitespace-pre-wrap">{t('healthNote', { text: alert.health_notes })}</p>}
    </>
  );
}

/** One patch test warning in words. */
export function usePatchText() {
  const t = useTranslations('clients');
  const { date } = useFormat();
  return useCallback((row: { category_name: string; state: PatchTestWarningState; valid_until: string | null; wait_hours?: number }) =>
    t(`warning.${row.state}`, { category: row.category_name, date: date(row.valid_until), hours: row.wait_hours ?? 0 }), [t, date]);
}

/** One line for each category, however many of its services are chosen. */
function PatchLines({ warnings }: { warnings: PatchTestWarning[] }) {
  const patchText = usePatchText();
  return [...new Map(warnings.map((row) => [row.category_id, row])).values()].map((row) => <p key={row.category_id}>{patchText(row)}</p>);
}

/** What a calendar entry or board card already carries; no request. Nothing when there is nothing to say. */
export function AlertNote({ alert, patchTests, compact }: { alert: ClientAlert | null; patchTests: PatchTestWarning[]; compact?: boolean }) {
  if (!alert && !patchTests.length) return null;
  return (
    <WarningBox compact={compact}>
      {alert && <AlertLines alert={alert} />}
      <PatchLines warnings={patchTests} />
    </WarningBox>
  );
}

export function ClientAlerts({ customerId, serviceIds, date, compact }: ClientAlertsProps) {
  const t = useTranslations('clients');
  const ts = useTranslations('schedule');
  const canView = useCan('health.view');
  const services = [...new Set(serviceIds)].sort().join();
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
  const asked = canView && customerId ? `${customerId}|${services}|${day}` : '';
  /** `data` is null when the warnings could not be read. */
  const [answer, setAnswer] = useState<{ client: string; data: ClientAlertsAnswer | null } | null>(null);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!asked) return;
    let current = true;
    const client = asked.split('|')[0];
    api.get<ClientAlertsAnswer>(`/clients/${encodeURIComponent(client)}/alerts`, { params: { service_ids: services, date: day } })
      .then(({ data }) => { if (current) setAnswer({ client, data }); })
      .catch((err) => {
        // A client who is not theirs has nothing to say to them.
        const hidden = axios.isAxiosError(err) && [403, 404].includes(err.response?.status ?? 0);
        if (current) setAnswer(hidden ? null : { client, data: null });
      });
    return () => { current = false; };
  }, [asked, services, day, tries]);

  // The last answer for the same client stays while a change of service or date is looked up.
  if (!asked || !answer || answer.client !== customerId) return null;
  // Not knowing is said aloud: silence would read as "nothing to worry about".
  if (!answer.data) {
    return (
      <WarningBox compact={compact}>
        <p>{t('alertsFailed')}</p>
        <Button type="button" size="sm" variant="outline" onClick={() => setTries((n) => n + 1)}>{ts('retry')}</Button>
      </WarningBox>
    );
  }
  const { alert, patch_tests } = answer.data;
  if (!alert.allergies && !alert.health_notes && !patch_tests.length) return null;
  return (
    <WarningBox compact={compact}>
      <AlertLines alert={alert} />
      <PatchLines warnings={patch_tests} />
    </WarningBox>
  );
}
