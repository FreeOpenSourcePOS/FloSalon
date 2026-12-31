'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { offers } from '@/lib/staff';
import type { Product, StaffMember } from '@/lib/types';
import { useCan } from '@/store/auth';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import type { Act, Problem, Room } from './types';

/** A refusal the desk can answer: who does it, another person or room, or booking over it. */
export function ProblemDialog({ problem, staff, products, rooms, busy, act, onClose }: {
  problem: Problem;
  staff: StaffMember[];
  products: Product[];
  rooms: Room[];
  busy: boolean;
  act: Act;
  onClose: () => void;
}) {
  const t = useTranslations('board');
  const tc = useTranslations('common');
  const to = useTranslations('orders');
  const tp = useTranslations('pos');
  const canOverride = useCan('appointments.override');
  const [reason, setReason] = useState('');
  const [staffId, setStaffId] = useState('');
  const [roomId, setRoomId] = useState('');

  const product = products.find((row) => row.id === problem.start?.line.service_id);
  const able = staff.filter((person) => !product || offers(person, product));
  const again = (extra: Record<string, unknown>) => {
    onClose();
    void act({ ...problem, body: { ...problem.body, ...extra } });
  };

  const clashes = problem.code === 'clash' ? problem.clashes : [];
  const types = [...new Set(clashes.map((clash) => clash.type))];
  const never = clashes.some((clash) => clash.severity === 'never');
  const override = clashes.some((clash) => clash.severity === 'override');
  const group = rooms.filter((room) => room.group_name === product?.resource_group);
  const otherRoom = types.some((type) => type === 'resource_full' || type === 'resource_out_of_use') && group.length > 1;

  const personSelect = (list: StaffMember[]) => (
    <Field label={to('stylist')} htmlFor="problem_staff">
      <Select id="problem_staff" value={staffId} onChange={(e) => setStaffId(e.target.value)} required>
        <option value="">{tp('assignStylist')}</option>
        {list.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
      </Select>
    </Field>
  );

  return (
    <Modal open onClose={onClose} title={problem.code === 'clash' ? t('clashTitle') : t('whoDoes', { service: problem.start?.line.name ?? '' })} className="max-w-md">
      {problem.code === 'needs_person' ? (
        <div className="space-y-4">
          {problem.free_people.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {problem.free_people.map((person) => (
                <Button key={person.id} variant="outline" disabled={busy} onClick={() => again({ staff_id: person.id })}>{person.name}</Button>
              ))}
            </div>
          ) : (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); again({ staff_id: staffId }); }}>
              <p className="text-sm">{t('noneFree')}</p>
              {personSelect(able)}
              <Button type="submit" disabled={busy}>{t('start')}</Button>
            </form>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <ul className="list-disc ps-5 text-sm">
            {types.map((type) => <li key={type}>{t(`clash.${type}`)}</li>)}
          </ul>
          {problem.start && (
            <form className="space-y-3 border-t border-border pt-3" onSubmit={(e) => { e.preventDefault(); again({ staff_id: staffId }); }}>
              {personSelect(able.filter((person) => person.id !== (problem.body.staff_id ?? problem.start!.line.staff_id)))}
              <Button type="submit" variant="outline" disabled={busy}>{t('startWithPerson')}</Button>
            </form>
          )}
          {problem.start && otherRoom && (
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); again({ resource_id: roomId }); }}>
              <Field label={t('room')} htmlFor="problem_room">
                <Select id="problem_room" value={roomId} onChange={(e) => setRoomId(e.target.value)} required>
                  <option value="">{t('chooseRoom')}</option>
                  {group.map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}
                </Select>
              </Field>
              <Button type="submit" variant="outline" disabled={busy}>{t('startInRoom')}</Button>
            </form>
          )}
          {never ? <p className="text-sm font-medium">{t('cannotBook')}</p>
            : override && !canOverride ? <p className="text-sm font-medium">{t('needManager')}</p>
              : (
                <form className="space-y-3 border-t border-border pt-3" onSubmit={(e) => { e.preventDefault(); again(override ? { override: { reason: reason.trim() }, book_anyway: true } : { book_anyway: true }); }}>
                  {override && (
                    <Field label={t('overrideReason')} htmlFor="problem_reason">
                      <Input id="problem_reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} required />
                    </Field>
                  )}
                  <Button type="submit" disabled={busy}>{t('bookAnyway')}</Button>
                </form>
              )}
          <div className="flex justify-end"><Button variant="outline" onClick={onClose}>{tc('close')}</Button></div>
        </div>
      )}
    </Modal>
  );
}
