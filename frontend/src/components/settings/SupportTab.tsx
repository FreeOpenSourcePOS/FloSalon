'use client';

import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { isPhoneOk } from '@/lib/phone';
import { useAuthStore, useCan } from '@/store/auth';
import { PhoneInput } from '@/components/PhoneInput';
import { Badge, type Tone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Check, Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';

const CATEGORIES = ['general', 'bug', 'printer', 'account', 'tax', 'feature'] as const;
const SEVERITIES = ['low', 'normal', 'high', 'urgent'] as const;

interface Ticket {
  client_ticket_id: string;
  subject: string;
  status: string;
  support_code: string | null;
  last_error: string | null;
  created_at: string;
}

const STATUS: Record<string, { tone: Tone; key: 'statusQueued' | 'statusSending' | 'statusDelivered' | 'statusFailed' }> = {
  pending: { tone: 'warning', key: 'statusQueued' },
  sending: { tone: 'warning', key: 'statusSending' },
  delivered: { tone: 'success', key: 'statusDelivered' },
  failed: { tone: 'danger', key: 'statusFailed' },
};

const EMPTY = { subject: '', message: '', category: 'general', severity: 'normal', include_diagnostics: false };
const NO_CONTACT = { contact_name: '', contact_email: '', contact_phone: '' };

export default function SupportTab() {
  const t = useTranslations('support');
  const tc = useTranslations('common');
  const te = useTranslations('errors');
  const apiError = useApiError();
  const { dateTime } = useFormat();
  const country = useAuthStore((state) => state.tenant?.country) || '';
  const canSeeTickets = useCan('settings.manage');
  const [form, setForm] = useState(EMPTY);
  const [contact, setContact] = useState(NO_CONTACT);
  // One id per draft, so sending the same draft twice cannot open two tickets.
  const [ticketId, setTicketId] = useState(() => crypto.randomUUID());
  const [sending, setSending] = useState(false);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const set = (values: Partial<typeof form>) => setForm((current) => ({ ...current, ...values }));

  const loadTickets = useCallback(async () => {
    if (!canSeeTickets) return;
    try {
      const { data } = await api.get('/support-ticket');
      setTickets(data.tickets);
    } catch (err) {
      toast.error(apiError(err, tc('loadFailed')));
    }
  }, [canSeeTickets, apiError, tc]);

  useEffect(() => {
    api.get('/support-ticket/profile')
      .then(({ data }) => setContact({ contact_name: data.contact_name, contact_email: data.contact_email, contact_phone: data.contact_phone }))
      .catch(() => {});
    void loadTickets();
  }, [loadTickets]);

  const waiting = tickets.some((ticket) => ticket.status === 'pending' || ticket.status === 'sending');
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void loadTickets(), 10_000);
    return () => clearInterval(timer);
  }, [waiting, loadTickets]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!isPhoneOk(contact.contact_phone, country)) {
      toast.error(te('invalidPhone'));
      return;
    }
    setSending(true);
    try {
      await api.post('/support-ticket', { client_ticket_id: ticketId, ...form, ...contact });
      toast.success(t('queued'));
      setForm(EMPTY);
      setTicketId(crypto.randomUUID());
      void loadTickets();
    } catch (err) {
      toast.error(apiError(err, t('submitFailed')));
    } finally {
      setSending(false);
    }
  }

  async function retry() {
    try {
      await api.post('/support-ticket/retry');
      void loadTickets();
    } catch (err) {
      const offline = axios.isAxiosError(err) && err.response?.data?.code === 'offline_mode';
      toast.error(offline ? t('offlineMode') : apiError(err, t('submitFailed')));
    }
  }

  return (
    <div className="grid max-w-5xl items-start gap-4 lg:grid-cols-2">
      <Card>
        <CardContent className="pt-4">
          <h2 className="mb-3 font-semibold">{t('raise')}</h2>
          <form onSubmit={submit} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('category')} htmlFor="ticket_category">
                <Select id="ticket_category" value={form.category} onChange={(e) => set({ category: e.target.value })}>
                  {CATEGORIES.map((key) => <option key={key} value={key}>{t(`categories.${key}`)}</option>)}
                </Select>
              </Field>
              <Field label={t('urgency')} htmlFor="ticket_severity">
                <Select id="ticket_severity" value={form.severity} onChange={(e) => set({ severity: e.target.value })}>
                  {SEVERITIES.map((key) => <option key={key} value={key}>{t(`urgencies.${key}`)}</option>)}
                </Select>
              </Field>
            </div>
            <Field label={t('subject')} htmlFor="ticket_subject">
              <Input id="ticket_subject" maxLength={255} value={form.subject} onChange={(e) => set({ subject: e.target.value })} required />
            </Field>
            <Field label={t('message')} htmlFor="ticket_message">
              <textarea
                id="ticket_message"
                rows={5}
                maxLength={20000}
                value={form.message}
                onChange={(e) => set({ message: e.target.value })}
                required
                className="w-full rounded-md border border-[var(--input)] bg-transparent px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[var(--ring)]"
              />
            </Field>
            <Field label={t('contactName')} htmlFor="ticket_name">
              <Input id="ticket_name" value={contact.contact_name} onChange={(e) => setContact({ ...contact, contact_name: e.target.value })} />
            </Field>
            <Field label={tc('email')} htmlFor="ticket_email">
              <Input id="ticket_email" type="email" dir="ltr" value={contact.contact_email} onChange={(e) => setContact({ ...contact, contact_email: e.target.value })} />
            </Field>
            <Field label={tc('phone')} htmlFor="ticket_phone">
              <PhoneInput id="ticket_phone" value={contact.contact_phone} onChange={(contact_phone) => setContact((current) => ({ ...current, contact_phone }))} defaultCountry={country} />
            </Field>
            <div>
              <Check id="ticket_diagnostics" label={t('diagnostics')} checked={form.include_diagnostics} onChange={(include_diagnostics) => set({ include_diagnostics })} />
              <p className="mt-1 text-xs text-[var(--muted-foreground)]">{t('diagnosticsHint')}</p>
            </div>
            <div className="space-y-2 rounded-md bg-[var(--secondary)] p-3 text-sm">
              <p>{t('disclosure')}</p>
              <p>{t('disclosureFirst')}</p>
            </div>
            <Button type="submit" disabled={sending}>{sending ? t('submitting') : t('submit')}</Button>
          </form>
        </CardContent>
      </Card>

      {canSeeTickets && (
        <Card>
          <CardContent className="space-y-3 pt-4">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">{t('earlier')}</h2>
              {tickets.some((ticket) => ticket.status === 'failed' || ticket.status === 'pending') && (
                <Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button>
              )}
            </div>
            {tickets.length === 0 && <p className="text-sm text-[var(--muted-foreground)]">{t('none')}</p>}
            {tickets.map((ticket) => {
              const status = STATUS[ticket.status];
              return (
                <div key={ticket.client_ticket_id} className="space-y-1 rounded-md border border-[var(--border)] p-3 text-sm">
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 break-words font-medium">{ticket.subject}</span>
                    <Badge tone={status?.tone}>{status ? t(status.key) : ticket.status}</Badge>
                  </div>
                  <div className="text-xs text-[var(--muted-foreground)]">{dateTime(ticket.created_at)}</div>
                  {ticket.support_code && <div>{t('supportCode')}: <bdi className="select-all font-mono font-medium">{ticket.support_code}</bdi></div>}
                  {ticket.status !== 'delivered' && ticket.last_error && <div className="text-xs text-[var(--destructive)]"><bdi>{ticket.last_error}</bdi></div>}
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
