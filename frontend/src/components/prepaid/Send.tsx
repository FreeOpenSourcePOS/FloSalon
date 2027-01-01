'use client';

/** Printing and sending a package, membership or voucher, and what a paid ticket has just sold. */
import type { ShareAnswer } from '@shared/prepaid-types';
import { MessageCircle, Printer } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { toE164 } from '@/lib/phone';
import { sendPrintJob } from '@/lib/printing';
import type { OrderItem } from '@/lib/types';
import { shareBillViaWhatsApp } from '@/lib/whatsapp-share';
import { useAuthStore, useCan } from '@/store/auth';

/** A line that sells a package, membership or voucher. One that uses them has a group or a cover. */
export const isSale = (item: OrderItem) => !!item.prepaid_id && item.prepaid_group == null && !item.prepaid_cover;

/** The message is read ahead, so that the window opens straight from the click. `refused`: no longer open. */
export function useShare(id: string, version?: number) {
  const [answer, setAnswer] = useState<ShareAnswer | null>(null);
  const [failed, setFailed] = useState<'refused' | 'load' | null>(null);

  const load = useCallback(async () => {
    try {
      setAnswer((await api.get<ShareAnswer>(`/prepaid/${id}/share`)).data);
      setFailed(null);
    } catch (err) {
      setAnswer(null);
      setFailed((err as { response?: { status?: number } }).response?.status === 409 ? 'refused' : 'load');
    }
  }, [id]);
  useEffect(() => { void load(); }, [load, version]);

  return { answer, failed, reload: load };
}

export function Send({ id, answer, printLabel, printCopy }: {
  id: string; answer: ShareAnswer | null; printLabel?: string; printCopy?: boolean;
}) {
  const t = useTranslations('prepaid');
  const tb = useTranslations('bill');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const tenant = useAuthStore((state) => state.tenant);
  const canPrint = useCan('printers.print');
  const [busy, setBusy] = useState(false);

  async function print(reprint: boolean) {
    setBusy(true);
    try {
      const { warnings } = await sendPrintJob(`/prepaid/${id}/print`, { reprint });
      toast.success(tc('done'));
      warnings.forEach((warning) => toast(warning));
    } catch (err) {
      toast.error(apiError(err, tb('printFailed')));
    }
    setBusy(false);
  }

  async function send() {
    const phone = toE164(answer!.phone || '', tenant?.country || '') ?? '';
    const opened = await shareBillViaWhatsApp({ businessName: tenant?.business_name || 'FloSalon', lines: answer!.text.split('\n') }, phone)
      .catch(() => false);
    if (!opened) toast.error(tb('whatsappFailed'));
  }

  return (
    <div className="flex flex-wrap gap-2">
      {canPrint && <Button variant="outline" disabled={busy} onClick={() => void print(false)}><Printer className="size-4" /> {printLabel ?? tb('print')}</Button>}
      {canPrint && printCopy && <Button variant="outline" disabled={busy} onClick={() => void print(true)}><Printer className="size-4" /> {t('printCopy')}</Button>}
      <Button variant="outline" disabled={!answer} onClick={() => void send()}><MessageCircle className="size-4" /> {tb('openWhatsApp')}</Button>
    </div>
  );
}

/** What the lines of a paid ticket sold, each ready to hand over. */
export function SoldPrepaid({ items }: { items: OrderItem[] }) {
  const canUse = useCan('prepaid.use');
  if (!canUse) return null;
  return (
    <>
      {items.filter((item) => item.status !== 'cancelled' && isSale(item))
        .map((item) => <Sold key={item.prepaid_id} id={item.prepaid_id!} name={item.product_name} />)}
    </>
  );
}

function Sold({ id, name }: { id: string; name: string }) {
  const t = useTranslations('prepaid');
  const ts = useTranslations('sell');
  const tc = useTranslations('common');
  const tp = useTranslations('payments');
  const { money, date } = useFormat();
  const { answer, failed, reload } = useShare(id);
  // Closed or replaced since: there is nothing to hand over.
  if (failed === 'refused') return null;
  if (failed) {
    return (
      <p role="alert" className="flex items-center justify-between gap-3 text-sm text-destructive">
        {name}: {tc('loadFailed')}
        <Button variant="outline" size="sm" onClick={() => void reload()}>{tp('retry')}</Button>
      </p>
    );
  }
  if (!answer) return <Skeleton className="h-28 rounded-xl" />;
  const held = answer.holding;
  const voucher = held.kind === 'voucher';
  return (
    <section aria-label={voucher ? `${held.name} ${held.code?.slice(-4)}` : held.name} className="space-y-2 rounded-xl border border-border p-3 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="min-w-0 break-words font-semibold">{held.name}</p>
        {voucher && <p className="text-lg font-bold tabular-nums">{money(held.price)}</p>}
      </div>
      {voucher && <p className="break-all font-mono text-lg font-semibold tracking-wider"><bdi dir="ltr">{held.code}</bdi></p>}
      {voucher && held.balance.amount < held.price && <p className="tabular-nums">{ts('balance', { amount: money(held.balance.amount) })}</p>}
      <p className="text-muted-foreground">{held.ends_on ? `${t('validTo')}: ${date(held.ends_on)}` : t('noEnd')}</p>
      <Send id={id} answer={answer} printLabel={voucher ? t('printVoucher') : undefined} />
    </section>
  );
}
