'use client';

import { Check, Contact, EllipsisVertical, FileText, NotebookPen, Plus, Printer, UserRound, UserX, XCircle } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import { useCan } from '@/store/auth';
import { AlertNote } from '@/components/clients/ClientAlerts';
import { FormulaItem } from '@/components/clients/FormulaItem';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '@/components/ui/menu';
import type { DialogKind } from './CardDialog';
import type { BoardLine, BoardVisit } from './types';

const MINUTE = 60_000;

export interface CardActions {
  start: (visit: BoardVisit, line: BoardLine) => void;
  finish: (visit: BoardVisit, line: BoardLine) => void;
  arrived: (visit: BoardVisit) => void;
  pay: (visit: BoardVisit) => void;
  slip: (visit: BoardVisit) => void;
  open: (kind: DialogKind, visit: BoardVisit) => void;
  /** Something was written beside the visit; reads the board again. */
  changed: () => void;
}

/** One client. `now` is the server's clock. */
export function VisitCard({ visit, column, today, now, busy, actions }: {
  visit: BoardVisit;
  column: 'waiting' | 'in_service' | 'ready';
  today: string;
  now: number;
  busy: boolean;
  actions: CardActions;
}) {
  const t = useTranslations('board');
  const tc = useTranslations('common');
  const tpr = useTranslations('products');
  const to = useTranslations('orders');
  const tcl = useTranslations('clients');
  const hasCard = useCan('customers.use') && !!visit.customer_id;
  const { money, number, time } = useFormat();
  const due = visit.visit_status === 'booked' || visit.visit_status === 'confirmed';
  const minutes = (ms: number) => number(Math.max(1, Math.ceil(ms / MINUTE)));

  function progress(line: BoardLine): string {
    const activeEnd = Date.parse(line.started_at!) + line.duration * MINUTE;
    const processingEnd = activeEnd + line.processing * MINUTE;
    if (now >= activeEnd && now < processingEnd) return t('resting', { minutes: minutes(processingEnd - now) });
    const end = processingEnd + line.finishing * MINUTE;
    return now < end ? t('minutesLeft', { minutes: minutes(end - now) }) : t('overBy', { minutes: minutes(now - end) });
  }

  const waited = visit.arrived_at ? number(Math.max(0, Math.floor((now - Date.parse(visit.arrived_at)) / MINUTE))) : null;

  return (
    <li>
      <Card className={visit.late ? 'border-amber-400 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950/40' : 'p-3'}>
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="truncate font-semibold">
              {due && <bdi className="me-1.5 tabular-nums">{time(visit.starts_at)}</bdi>}
              {visit.token !== null && <bdi className="me-1.5 text-muted-foreground">#{number(visit.token)}</bdi>}
              <bdi>{visit.customer_name}</bdi>
            </h3>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 empty:hidden">
              {due && <Badge>{t('booked')}</Badge>}
              {visit.late && <Badge tone="warning">{t('late')}</Badge>}
              {column === 'waiting' && !due && waited !== null && <Badge tone="accent">{t('waited', { minutes: waited })}</Badge>}
              {column === 'waiting' && !due && !!visit.wait_minutes && <Badge>{t('expected', { minutes: number(visit.wait_minutes) })}</Badge>}
              {visit.business_date !== today && <Badge tone="warning">{t('leftOpen')}</Badge>}
              {column === 'ready' && visit.stage === 'part_paid' && <Badge tone="warning">{t('partPaid')}</Badge>}
              {column === 'ready' && visit.one_ticket && <Badge>{t('sharedTicket')}</Badge>}
            </div>
          </div>
          {column === 'ready' && visit.amount > 0 && <span className="whitespace-nowrap font-bold tabular-nums">{money(visit.amount)}</span>}
          <Menu>
            <MenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={t('actionsFor', { name: visit.customer_name })}>
                <EllipsisVertical aria-hidden="true" className="size-4" />
              </Button>
            </MenuTrigger>
            <MenuContent align="end">
              {hasCard && <MenuItem asChild><Link href={`/customers/card?id=${visit.customer_id}`}><Contact /> {tcl('openCard')}</Link></MenuItem>}
              {visit.lines.length > 0 && <MenuItem onSelect={() => actions.open('staff', visit)}><UserRound /> {t('changeStaff')}</MenuItem>}
              <MenuItem onSelect={() => actions.open('add', visit)}><Plus /> {tpr('add')}</MenuItem>
              <MenuItem onSelect={() => actions.slip(visit)}><Printer /> {t('printSlip')}</MenuItem>
              <MenuItem onSelect={() => actions.open('note', visit)}><NotebookPen /> {t('note')}</MenuItem>
              {column === 'waiting' && (
                <>
                  <MenuSeparator />
                  {due && visit.late && <MenuItem destructive onSelect={() => actions.open('noShow', visit)}><UserX /> {t('noShow')}</MenuItem>}
                  <MenuItem destructive onSelect={() => actions.open('cancel', visit)}><XCircle /> {t('cancelVisit')}</MenuItem>
                </>
              )}
            </MenuContent>
          </Menu>
        </div>

        <div className="mt-2 empty:hidden"><AlertNote alert={visit.client_alert} patchTests={visit.patch_warnings} compact /></div>
        {visit.last_formula && column !== 'ready' && (
          <div className="mt-2">
            <FormulaItem formula={visit.last_formula} appointmentId={visit.id} onChanged={actions.changed} />
          </div>
        )}

        {(visit.notes || visit.customer_notes) && (
          <div className="mt-2 space-y-0.5 text-xs">
            {visit.notes && <p className="flex gap-1.5 text-muted-foreground"><FileText aria-hidden="true" className="mt-px size-3.5 shrink-0" />{visit.notes}</p>}
            {visit.customer_notes && <p className="rounded-md bg-amber-100 px-1.5 py-0.5 text-amber-900 dark:bg-amber-950 dark:text-amber-200">{visit.customer_notes}</p>}
          </div>
        )}

        <ul className="mt-2 space-y-1.5 text-sm">
          {visit.lines.map((line) => (
            <li key={line.id} className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <p className="truncate">
                  {line.name} · <span className="text-muted-foreground">{line.staff_name ?? t('anyone')}{line.resource_name && ` · ${line.resource_name}`}</span>
                </p>
                {line.status === 'in_progress' && line.started_at && <p className="text-xs text-muted-foreground">{progress(line)}</p>}
              </div>
              {line.status === 'done' && <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Check aria-hidden="true" className="size-3.5" />{tc('done')}</span>}
              {line.status === 'in_progress' && (
                <Button size="sm" disabled={busy} aria-label={`${tc('done')}: ${line.name}`} onClick={() => actions.finish(visit, line)}>{tc('done')}</Button>
              )}
              {line.status === 'pending' && column !== 'ready' && !due && (
                <Button size="sm" variant="outline" disabled={busy} aria-label={`${t('start')}: ${line.name}`} onClick={() => actions.start(visit, line)}>{t('start')}</Button>
              )}
            </li>
          ))}
        </ul>

        {due && <Button size="sm" className="mt-3 w-full" disabled={busy} onClick={() => actions.arrived(visit)}>{t('arrived')}</Button>}
        {column === 'in_service' && (
          <Button size="sm" variant="ghost" className="mt-2" onClick={() => actions.open('add', visit)}><Plus aria-hidden="true" className="size-4" /> {tc('add')}</Button>
        )}
        {column === 'ready' && <Button className="mt-3 w-full" disabled={busy} onClick={() => actions.pay(visit)}>{to('takePayment')}</Button>}
      </Card>
    </li>
  );
}
