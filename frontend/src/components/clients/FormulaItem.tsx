'use client';

/** One colour formula, with copying it for today and changing today's own. */
import { Copy, Pencil } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { MAX_FORMULA_LENGTH, type FormulaAnswer, type VisitClientExtras } from '@shared/client-types';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Product } from '@/lib/types';
import { useCan } from '@/store/auth';

/** From a calendar entry it may not say whose it is. */
type Formula = NonNullable<VisitClientExtras['last_formula']>;

export function FormulaItem({ formula, appointmentId, onChanged, readOnly }: {
  formula: Formula;
  /** The visit a copy is written for. */
  appointmentId?: string;
  onChanged: () => void;
  readOnly?: boolean;
}) {
  const t = useTranslations('clients');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { date } = useFormat();
  const canWrite = useCan('appointments.use');
  const [editing, setEditing] = useState<Formula | null>(null);
  const [busy, setBusy] = useState(false);
  // Today's own formula is changed, not copied.
  const current = formula.editable && (!appointmentId || formula.appointment_id === appointmentId);

  async function copy() {
    setBusy(true);
    try {
      const { data } = await api.post<FormulaAnswer>(`/clients/formulas/${formula.id}/copy`, { appointment_id: appointmentId ?? null });
      toast.success(t('formulaCopied'));
      setEditing(data.formula);
      onChanged();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
    setBusy(false);
  }

  return (
    <div className="flex items-start gap-2 rounded-lg bg-secondary px-3 py-2 text-sm">
      <div className="min-w-0 flex-1">
        <p className="whitespace-pre-wrap break-words">{formula.formula}</p>
        <p className="text-xs text-muted-foreground">
          {[formula.service_name, date(formula.business_date), formula.staff_name].filter(Boolean).join(' · ')}
        </p>
      </div>
      {canWrite && !readOnly && (current ? (
        <Button type="button" size="sm" variant="outline" aria-label={`${tc('edit')}: ${formula.service_name}`} onClick={() => setEditing(formula)}>
          <Pencil aria-hidden="true" className="size-4" /> {tc('edit')}
        </Button>
      ) : (
        <Button type="button" size="sm" variant="outline" disabled={busy} aria-label={`${t('copy')}: ${formula.service_name}`} onClick={() => void copy()}>
          <Copy aria-hidden="true" className="size-4" /> {t('copy')}
        </Button>
      ))}
      {editing && (
        <FormulaDialog formula={editing} onClose={() => setEditing(null)} onSaved={onChanged} />
      )}
    </div>
  );
}

/** Writes a new formula, or changes one written today. */
export function FormulaDialog({ customerId, formula, onClose, onSaved }: {
  /** For a new formula. */
  customerId?: string;
  formula: Formula | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations('clients');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [text, setText] = useState(formula?.formula ?? '');
  const [serviceId, setServiceId] = useState('');
  const [services, setServices] = useState<Product[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (formula) return;
    api.get('/products', { params: { active: 'true', kind: 'service' } })
      .then(({ data }) => setServices(data.products))
      .catch((err) => toast.error(apiError(err, tc('loadFailed'))));
  }, [formula, apiError, tc]);

  async function save(event: FormEvent) {
    event.preventDefault();
    const service = services?.find((row) => row.id === serviceId);
    setBusy(true);
    try {
      if (formula) await api.put(`/clients/formulas/${formula.id}`, { formula: text });
      else await api.post(`/clients/${customerId}/formulas`, { formula: text, service_name: service!.name, category_id: service!.category_id });
      toast.success(tc('saved'));
      onSaved();
      onClose();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={formula ? `${t('formula')} · ${formula.service_name}` : t('newFormula')} className="max-w-md">
      <form onSubmit={save} className="space-y-4">
        {!formula && (
          <Field label={tc('service')} htmlFor="formula_service">
            <Select id="formula_service" value={serviceId} required autoFocus onChange={(e) => setServiceId(e.target.value)}>
              <option value="">{services ? t('chooseService') : tc('loading')}</option>
              {services?.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label={t('formula')} htmlFor="formula_text" hint={t('formulaHint')}>
          <Textarea id="formula_text" rows={4} maxLength={MAX_FORMULA_LENGTH} value={text} required onChange={(e) => setText(e.target.value)} />
        </Field>
        <Button type="submit" size="lg" className="w-full" disabled={busy}>{tc('save')}</Button>
      </form>
    </Modal>
  );
}
