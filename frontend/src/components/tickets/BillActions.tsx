'use client';

import { useState } from 'react';
import { MessageCircle, Printer } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { toE164 } from '@/lib/phone';
import { printBill } from '@/lib/printing';
import type { Bill, Order } from '@/lib/types';
import { shareBillViaWhatsApp } from '@/lib/whatsapp-share';
import { useAuthStore, useCan } from '@/store/auth';
import { PhoneInput } from '@/components/PhoneInput';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';

/** Print and share buttons for a billed ticket. */
export function BillActions({ order, bill, customerPhone }: { order: Order; bill: Bill; customerPhone?: string | null }) {
  const t = useTranslations('bill');
  const te = useTranslations('errors');
  const apiError = useApiError();
  const { money, date, number } = useFormat();
  const tenant = useAuthStore((state) => state.tenant);
  const canPrint = useCan('printers.print');
  const country = tenant?.country || '';
  const savedPhone = toE164(customerPhone || '', country);
  const [askPhone, setAskPhone] = useState(false);
  const [phone, setPhone] = useState('');
  const [printing, setPrinting] = useState(false);

  async function share(target: string | null) {
    if (!target) {
      toast.error(te('invalidPhone'));
      return;
    }
    const items = (order.items || []).filter((item) => item.status !== 'cancelled');
    const opened = await shareBillViaWhatsApp({
      businessName: tenant?.business_name || 'FloSalon',
      lines: [
        t('number', { number: bill.bill_number }),
        `${t('date')}: ${date(order.created_at)}`,
        '',
        ...items.map((item) => `${number(item.quantity)} × ${item.product_name} - ${money(item.total)}`),
        '',
        ...(bill.discount_amount > 0 ? [`${t('discount')}: -${money(bill.discount_amount)}`] : []),
        `*${t('total')}: ${money(bill.total)}*`,
        '',
        t('thanks'),
      ],
    }, target).catch(() => false);
    if (opened) setAskPhone(false);
    else toast.error(t('whatsappFailed'));
  }

  async function print() {
    setPrinting(true);
    try {
      const warnings = await printBill(bill.id);
      toast.success(t('printed'));
      for (const warning of warnings) toast(warning, { duration: 8000 });
    } catch (err) {
      toast.error(apiError(err, t('printFailed')));
    } finally {
      setPrinting(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" className="flex-1" onClick={() => (savedPhone ? void share(savedPhone) : setAskPhone(!askPhone))}>
          <MessageCircle className="h-4 w-4" /> {t('shareWhatsApp')}
        </Button>
        {canPrint && (
          <Button variant="outline" className="flex-1" onClick={print} disabled={printing}>
            <Printer className="h-4 w-4" /> {t('print')}
          </Button>
        )}
      </div>
      {askPhone && !savedPhone && (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void share(toE164(phone, country)); }}>
          <Field label={t('phoneForShare')} htmlFor="share_phone">
            <PhoneInput id="share_phone" value={phone} onChange={setPhone} defaultCountry={country} required />
          </Field>
          <Button type="submit" size="sm">{t('openWhatsApp')}</Button>
        </form>
      )}
    </div>
  );
}
