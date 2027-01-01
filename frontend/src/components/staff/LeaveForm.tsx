'use client';

import axios from 'axios';
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { StaffMember } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Check, Field } from '@/components/ui/field';
import { Segmented } from '@/components/ui/segmented';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

interface Booking {
  id: string;
  client: string;
  service: string;
  local_start: string | null;
  business_date: string;
}
type ClashType = 'staff_busy' | 'cleanup_only' | 'outside_hours' | 'on_break' | 'blocked_time' | 'staff_on_leave' | 'service_not_offered';

/** Marks a person as left, after asking where their appointments go. */
export function LeaveForm({ member, onSaved }: { member: StaffMember; onSaved: () => void }) {
  const t = useTranslations('staff');
  const tc = useTranslations('common');
  const to = useTranslations('orders');
  const tp = useTranslations('pos');
  const ts = useTranslations('support');
  const apiError = useApiError();
  const { date, number } = useFormat();
  const [current, setCurrent] = useState<{ version: number; upcoming: Booking[] } | null>(null);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [failed, setFailed] = useState(false);
  const [move, setMove] = useState<'move' | 'unassign'>('move');
  const [moveTo, setMoveTo] = useState('');
  const [unassignClashes, setUnassignClashes] = useState(false);
  const [clashes, setClashes] = useState<(Booking & { types: ClashType[] })[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    Promise.all([api.get(`/staff/${member.id}`), api.get('/staff', { params: { active: 'true' } })])
      .then(([one, all]) => { setStaff(all.data.staff); setCurrent(one.data.staff); })
      .catch(() => setFailed(true));
  }, [member.id]);
  useEffect(load, [load]);

  // Store time as written, so no zone moves it.
  const when = (booking: Booking) => (booking.local_start
    ? `${date(booking.local_start.slice(0, 10))}, ${booking.local_start.slice(11)}`
    : date(booking.business_date));

  async function leave(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const { data } = await api.post(`/staff/${member.id}/leave-salon`, {
        version: current!.version,
        ...(current!.upcoming.length ? { move_to: move === 'move' ? moveTo : null, unassign_clashes: unassignClashes } : {}),
      });
      toast.success(data.unassigned.length ? t('unassignedToast', { count: number(data.unassigned.length) }) : tc('saved'));
      onSaved();
    } catch (err) {
      const answer = axios.isAxiosError(err) ? err.response?.data : undefined;
      if (answer?.code === 'clash') setClashes(answer.clashes);
      else if (answer?.code === 'stale' || answer?.code === 'choose') {
        toast.error(t('staleAgain'));
        load();
      } else toast.error(apiError(err, tc('saveFailed')));
      setSaving(false);
    }
  }

  if (failed) {
    return (
      <div className="space-y-3">
        <p className="text-sm">{tc('loadFailed')}</p>
        <Button variant="outline" onClick={load}>{ts('retry')}</Button>
      </div>
    );
  }
  if (!current) return <Skeleton className="h-32" />;
  const { upcoming } = current;

  return (
    <form onSubmit={leave} className="space-y-4">
      <p className="text-sm">{t('leaveText', { name: member.name })}</p>
      {upcoming.length > 0 && (
        <>
          <p className="text-sm font-medium">{t('leaveBookings', { count: number(upcoming.length) })}</p>
          <ul className="max-h-40 divide-y divide-border overflow-y-auto rounded-xl border border-border text-sm">
            {upcoming.map((booking) => (
              <li key={booking.id} className="px-3.5 py-2">
                <span className="font-medium">{booking.client}</span>
                <span className="block text-xs text-muted-foreground">{when(booking)} · {booking.service}</span>
              </li>
            ))}
          </ul>
          <Segmented
            label={t('leaveChoice')}
            value={move}
            onChange={(value) => { setMove(value); setClashes([]); }}
            options={[{ value: 'move', label: t('moveTo') }, { value: 'unassign', label: t('needsPerson') }]}
            className="w-full"
          />
          {move === 'move' && (
            <>
              <Field label={to('stylist')} htmlFor="leave_move_to">
                <Select id="leave_move_to" value={moveTo} onChange={(e) => { setMoveTo(e.target.value); setClashes([]); }} required>
                  <option value="">{tp('assignStylist')}</option>
                  {staff.filter((person) => person.id !== member.id && person.does_services)
                    .map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
                </Select>
              </Field>
              <Check id="leave_unassign_clashes" label={t('unassignClashes')} checked={unassignClashes} onChange={setUnassignClashes} />
            </>
          )}
          {clashes.length > 0 && !unassignClashes && (
            <div role="alert" className="space-y-1 text-sm text-destructive">
              <p className="font-medium">{t('clashList')}</p>
              <ul className="max-h-32 overflow-y-auto">
                {clashes.map((booking) => (
                  <li key={booking.id}>{booking.client}, {when(booking)}: {booking.types.map((type) => t(`clash.${type}`)).join(', ')}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      <Button type="submit" size="lg" className="w-full" disabled={saving}>{t('markLeft')}</Button>
    </form>
  );
}
