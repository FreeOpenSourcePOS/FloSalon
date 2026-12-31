'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { CANCEL_REASONS } from '@shared/scheduling-types';
import { offers } from '@/lib/staff';
import type { Product, StaffMember } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Segmented } from '@/components/ui/segmented';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import type { Act, BoardVisit, Request } from './types';

export type DialogKind = 'staff' | 'add' | 'note' | 'cancel' | 'noShow';

interface Props {
  visit: BoardVisit;
  staff: StaffMember[];
  products: Product[];
  busy: boolean;
  act: Act;
  onClose: () => void;
}

/** The forms of the card menu. Typed input stays when somebody else changed the appointment first. */
export function CardDialog({ kind, ...props }: Props & { kind: DialogKind }) {
  const t = useTranslations('board');
  const tpr = useTranslations('products');
  const title = { staff: t('changeStaff'), add: tpr('add'), note: t('note'), cancel: t('cancelVisit'), noShow: t('noShow') }[kind];
  const Form = { staff: StaffForm, add: AddForm, note: NoteForm, cancel: CancelForm, noShow: CancelForm }[kind];
  return (
    <Modal open onClose={props.onClose} title={`${title} · ${props.visit.customer_name}`} className="max-w-md">
      <Form {...props} noShow={kind === 'noShow'} />
    </Modal>
  );
}

/** Sends with the version the form was opened on, so that another person's change is not written over. */
function useSave({ visit, act, onClose }: Props) {
  const tc = useTranslations('common');
  const [version, setVersion] = useState(visit.version);
  return async (request: (version: number) => Omit<Request, 'done'>) => {
    const result = await act({ ...request(version), done: () => { toast.success(tc('saved')); onClose(); } });
    if (result.version !== undefined) setVersion(result.version);
  };
}

function Save({ busy }: { busy: boolean }) {
  const tc = useTranslations('common');
  return <Button type="submit" size="lg" className="w-full" disabled={busy}>{tc('save')}</Button>;
}

function StaffForm(props: Props) {
  const { visit, staff, products, busy } = props;
  const tp = useTranslations('pos');
  const save = useSave(props);
  const [chosen, setChosen] = useState<Record<string, string>>({});

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save((version) => ({
          method: 'put', url: `/appointments/${visit.id}`,
          body: { version, lines: visit.lines.map((line) => ({ id: line.id, staff_id: chosen[line.id] })) },
        }));
      }}
    >
      {visit.lines.map((line) => {
        const product = products.find((row) => row.id === line.service_id);
        const able = staff.filter((person) => person.id === line.staff_id || !product || offers(person, product));
        return (
          <Field key={line.id} label={line.name} htmlFor={`staff_${line.id}`}>
            <Select id={`staff_${line.id}`} value={chosen[line.id] ?? line.staff_id ?? ''} onChange={(e) => setChosen({ ...chosen, [line.id]: e.target.value })}>
              {!line.staff_id && <option value="">{tp('assignStylist')}</option>}
              {able.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
            </Select>
          </Field>
        );
      })}
      <Save busy={busy || !Object.entries(chosen).some(([id, staffId]) => visit.lines.find((line) => line.id === id)?.staff_id !== staffId)} />
    </form>
  );
}

function AddForm(props: Props) {
  const { visit, staff, products, busy } = props;
  const t = useTranslations('board');
  const tc = useTranslations('common');
  const to = useTranslations('orders');
  const save = useSave(props);
  const [kind, setKind] = useState<'service' | 'retail'>('service');
  const [productId, setProductId] = useState('');
  const [staffId, setStaffId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const service = kind === 'service';
  const product = products.find((row) => row.id === productId);

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save((version) => (service
          ? {
            method: 'post', url: `/appointments/${visit.id}/lines`,
            body: { version, lines: [{ service_id: productId, staff_id: staffId || 'any' }] },
          }
          : {
            method: 'post', url: `/appointments/${visit.id}/products`,
            body: { version, items: [{ product_id: productId, quantity: Number(quantity), ...(staffId ? { performed_by_user_id: staffId } : {}) }] },
          }));
      }}
    >
      <Segmented<'service' | 'retail'>
        label={t('what')}
        value={kind}
        onChange={(next) => { setKind(next); setProductId(''); setStaffId(''); }}
        options={[{ value: 'service', label: tc('service') }, { value: 'retail', label: tc('retail') }]}
      />
      <Field label={service ? tc('service') : tc('retail')} htmlFor="add_product">
        <Select id="add_product" value={productId} onChange={(e) => { setProductId(e.target.value); setStaffId(''); }} required>
          <option value="">{service ? t('chooseService') : t('chooseProduct')}</option>
          {products.filter((row) => (row.kind === 'retail') !== service).map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
        </Select>
      </Field>
      {!service && (
        <Field label={t('quantity')} htmlFor="add_quantity">
          <Input id="add_quantity" type="number" min={1} step={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} required />
        </Field>
      )}
      <Field label={to('stylist')} htmlFor="add_staff">
        <Select id="add_staff" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
          <option value="">{service ? t('anyone') : tc('none')}</option>
          {staff.filter((person) => !service || !product || offers(person, product)).map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
        </Select>
      </Field>
      <Save busy={busy} />
    </form>
  );
}

function NoteForm(props: Props) {
  const { visit, busy } = props;
  const t = useTranslations('board');
  const save = useSave(props);
  const [notes, setNotes] = useState(visit.notes ?? '');

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save((version) => ({ method: 'put', url: `/appointments/${visit.id}`, body: { version, notes } }));
      }}
    >
      <Field label={t('note')} htmlFor="visit_note">
        <Textarea id="visit_note" rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <Save busy={busy} />
    </form>
  );
}

/** Cancelling needs a reason; for a no-show a note is enough, and may be left out. */
function CancelForm(props: Props & { noShow?: boolean }) {
  const { visit, busy, noShow, onClose } = props;
  const t = useTranslations('board');
  const tc = useTranslations('common');
  const save = useSave(props);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save((version) => ({
          method: 'patch', url: `/appointments/${visit.id}/status`,
          body: { version, note, ...(noShow ? { status: 'no_show' } : { status: 'cancelled', reason }) },
        }));
      }}
    >
      {!noShow && (
        <Field label={t('reason')} htmlFor="cancel_reason">
          <Select id="cancel_reason" value={reason} onChange={(e) => setReason(e.target.value)} required>
            <option value="">{t('chooseReason')}</option>
            {CANCEL_REASONS.map((key) => <option key={key} value={key}>{t(`reasons.${key}`)}</option>)}
          </Select>
        </Field>
      )}
      <Field label={t('note')} htmlFor="cancel_note">
        <Input id="cancel_note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} required={reason === 'other'} />
      </Field>
      <div className="flex gap-2">
        <Button type="button" variant="outline" className="flex-1" onClick={onClose}>{tc('back')}</Button>
        <Button type="submit" variant="destructive" className="flex-1" disabled={busy}>{noShow ? t('noShow') : t('cancelVisit')}</Button>
      </div>
    </form>
  );
}
