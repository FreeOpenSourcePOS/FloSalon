/** The texts for WhatsApp and the record of opening them (docs/design/daily-running.md 1). */
import { useCallback, useEffect, useMemo } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { localOf } from '@shared/calendar';
import { fillText, type ClientMessage, type MessageKind, type MessageRequest, type MessageSettings, type Placeholder } from '@shared/daily-types';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { useLiveGet } from '@/hooks/useLiveGet';
import api from '@/lib/api';
import { shareBillViaWhatsApp } from '@/lib/whatsapp-share';
import { useAuthStore, useCan } from '@/store/auth';

export type Values = Partial<Record<Placeholder, string>>;
/** `waitlistAsk` is a message about no particular time, so the salon's offer text does not fit it. */
export type TextKind = MessageKind | 'waitlistAsk';
export type MessageText = (kind: TextKind, values: Values) => string;

/**
 * Gives the text of a message: the salon's own, else the translated standard one. Null until the salon's texts
 * are there, which must be before the click: nothing may be awaited between it and the WhatsApp window.
 * Each use asks the server, so a list calls it once and hands it to its rows.
 */
export function useMessageText(): MessageText | null {
  const t = useTranslations('daily');
  const salon = useAuthStore((state) => state.tenant?.business_name) || 'FloSalon';
  const canManage = useCan('appointments.manage');
  const { last, failed } = useLiveGet<{ settings: MessageSettings }>(canManage ? '/reminders/settings' : null);
  const settings = last?.settings;

  useEffect(() => { if (failed) toast.error(t('textsFailed'), { id: 'message-texts' }); }, [failed, t]);

  return useMemo(() => (settings ? (kind: TextKind, values: Values) => {
    const own = kind === 'waitlistAsk' ? '' : settings[`${kind}_text`];
    return fillText(own || (t.raw(`standard.${kind}`) as string), { salon, ...values });
  } : null), [settings, salon, t]);
}

/** Opens WhatsApp and records it when it opened. Call it directly from the click. True when recorded. */
export function useSendMessage() {
  const t = useTranslations('daily');
  const tb = useTranslations('bill');
  const apiError = useApiError();
  const salon = useAuthStore((state) => state.tenant?.business_name) || 'FloSalon';
  return useCallback(async (phone: string, text: string, record: MessageRequest) => {
    const opened = await shareBillViaWhatsApp({ businessName: salon, lines: text.split('\n') }, phone).catch(() => false);
    if (!opened) {
      toast.error(tb('whatsappFailed'));
      return false;
    }
    try {
      await api.post('/reminders/messages', record);
      return true;
    } catch (err) {
      toast.error(apiError(err, t('notRecorded')));
      return false;
    }
  }, [salon, t, tb, apiError]);
}

/** Who opened or marked a message, and when. */
export function useMessageNote() {
  const t = useTranslations('daily');
  const th = useTranslations('calendar');
  const { dateTime } = useFormat();
  return useCallback((message: ClientMessage) => t(message.how === 'whatsapp' ? 'openedBy' : 'markedBy', {
    name: message.by_name ?? th('history.system'), time: dateTime(message.at),
  }), [t, th, dateTime]);
}

/** Only a record of today can be undone. */
export function useMadeToday() {
  const timezone = useAuthStore((state) => state.tenant?.timezone) || 'UTC';
  return useCallback((message: ClientMessage) =>
    localOf(Date.parse(message.at), timezone).slice(0, 10) === localOf(Date.now(), timezone).slice(0, 10), [timezone]);
}

/** After a row has gone, the focus would be lost: it goes to `target` instead. */
export function keepFocus(target: HTMLElement | null) {
  requestAnimationFrame(() => {
    if (document.activeElement === document.body) target?.focus({ preventScroll: true });
  });
}
