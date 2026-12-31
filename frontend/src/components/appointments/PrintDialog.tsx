'use client';

/** The day sheet, printed by the browser. Phone numbers only when ticked. */
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Check, Field } from '@/components/ui/field';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { useFormat } from '@/hooks/useFormat';
import type { Visit } from '@/lib/types';
import { useAuthStore } from '@/store/auth';
import type { Schedule } from './model';
import { isGone } from './status';

/** Only the sheet is on paper, in black on white whatever the theme. */
const PRINT_STYLE = `@media print {
  body > *:not(.day-sheet) { display: none !important; }
  .day-sheet { display: block !important; background: #fff; color: #000; }
}`;

export function PrintDialog({ open, onClose, date, visits, schedule }: {
  open: boolean;
  onClose: () => void;
  date: string;
  visits: Visit[];
  schedule: Schedule;
}) {
  const t = useTranslations('calendar');
  const tb = useTranslations('bill');
  const ts = useTranslations('staff');
  const { fullDate, time } = useFormat();
  const business = useAuthStore((state) => state.tenant?.business_name);
  const [person, setPerson] = useState('');
  const [phones, setPhones] = useState(false);

  const rows = visits
    .filter((visit) => visit.business_date === date && !isGone(visit.visit_status))
    .flatMap((visit) => visit.lines.filter((line) => !person || line.staff_id === person).map((line) => ({ visit, line })))
    .sort((a, b) => (a.line.starts_at ?? a.visit.starts_at).localeCompare(b.line.starts_at ?? b.visit.starts_at));

  return (
    <>
      <Modal open={open} onClose={onClose} title={t('print')}>
        <div className="space-y-3">
          <Field label={t('person')} htmlFor="print_person">
            <Select id="print_person" value={person} onChange={(e) => setPerson(e.target.value)}>
              <option value="">{t('allStaff')}</option>
              {schedule.staff.filter((one) => one.does_services).map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
            </Select>
          </Field>
          <Check id="print_phones" label={t('printPhones')} checked={phones} onChange={setPhones} />
          <Button className="w-full" onClick={() => window.print()}>{tb('print')}</Button>
        </div>
      </Modal>
      {open && createPortal(
        <div className="day-sheet hidden text-sm">
          <style>{PRINT_STYLE}</style>
          <h1 className="text-lg font-bold">{business} · {fullDate(date)}</h1>
          {!rows.length && <p>{t('empty')}</p>}
          <table className="mt-3 w-full border-collapse [&_td]:border-t [&_td]:border-black/30 [&_td]:py-1 [&_td]:pe-3 [&_td]:align-top">
            <tbody>
              {rows.map(({ visit, line }) => (
                <tr key={line.id} className="break-inside-avoid">
                  <td className="whitespace-nowrap"><bdi>{line.starts_at ? time(line.starts_at) : `#${visit.token}`}</bdi></td>
                  <td>{visit.customer_name}{phones && visit.customer_phone && <><br /><bdi dir="ltr">{visit.customer_phone}</bdi></>}</td>
                  <td>{line.name}</td>
                  <td>{line.staff_name ?? ts('needsPerson')}</td>
                  <td className="whitespace-pre-wrap">{visit.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
        document.body,
      )}
    </>
  );
}
