'use client';

import axios from 'axios';
import { Banknote, CalendarPlus, Clock, Scissors, UserPlus, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { PatchTestRefusal } from '@shared/client-types';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import { useLive } from '@/hooks/useLive';
import api from '@/lib/api';
import { sendPrintJob } from '@/lib/printing';
import type { Product, StaffMember } from '@/lib/types';
import { CardDialog, type DialogKind } from '@/components/board/CardDialog';
import { ProblemDialog } from '@/components/board/ProblemDialog';
import type { Act, Board, BoardVisit, Problem, Request } from '@/components/board/types';
import { VisitCard, type CardActions } from '@/components/board/VisitCard';
import { PatchTestDialog } from '@/components/clients/PatchTestDialog';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { LiveNote } from '@/components/ui/live-note';
import { PageHeader } from '@/components/ui/page-header';
import { Skeleton } from '@/components/ui/skeleton';

/** Waiting times and who is free move on by themselves. */
const TICK_MS = 30_000;
const LINK = 'inline-flex h-9 items-center gap-2 rounded-lg px-4 text-sm font-medium shadow-xs outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50';

export default function BoardPage() {
  const t = useTranslations('board');
  const tc = useTranslations('common');
  const ts = useTranslations('schedule');
  const tst = useTranslations('staff');
  const to = useTranslations('orders');
  const apiError = useApiError();
  const router = useRouter();
  const { time, number } = useFormat();

  // `offset` is the server's clock less this device's.
  const [board, setBoard] = useState<(Board & { offset: number }) | null>(null);
  const [failed, setFailed] = useState(false);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<{ kind: DialogKind; id: string } | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [patch, setPatch] = useState<{ request: Request; refusal: PatchTestRefusal } | null>(null);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get<Board>('/board');
      setBoard({ ...data, offset: Date.parse(data.now) - Date.now() });
      setNow(Date.now());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  const loadLists = useCallback(async () => {
    try {
      const [people, items] = await Promise.all([
        api.get('/staff', { params: { active: 'true' } }),
        api.get('/products', { params: { active: 'true' } }),
      ]);
      setStaff((people.data.staff as StaffMember[]).filter((person) => person.does_services));
      setProducts(items.data.products);
    } catch (err) {
      toast.error(apiError(err, tc('loadFailed')));
    }
  }, [apiError, tc]);

  useEffect(() => {
    void load();
    void loadLists();
    const timer = setInterval(() => void load(), TICK_MS);
    return () => clearInterval(timer);
  }, [load, loadLists]);

  const live = useLive(['visits', 'tickets', 'schedule', 'staff'], () => { void load(); void loadLists(); });

  const act: Act = async (request) => {
    setBusy(true);
    try {
      const { data } = await api[request.method](request.url, request.body);
      await load();
      request.done?.(data);
    } catch (err) {
      const body = axios.isAxiosError(err) ? err.response?.data : undefined;
      if (body?.code === 'clash' || body?.code === 'needs_person') {
        setProblem({ ...request, ...body });
      } else if (body?.code === 'patch_test') {
        setPatch({ request, refusal: body });
      } else if (body?.code === 'stale') {
        toast.error(tst('staleAgain'));
        await load();
        return { version: body.current.version };
      } else {
        toast.error(body?.code === 'nobody_free' ? t('nobodyFreeFor') : apiError(err, tc('saveFailed')));
        await load();
      }
    } finally {
      setBusy(false);
    }
    return {};
  };

  async function printSlip(visitId: string) {
    try {
      const { warnings } = await sendPrintJob(`/print/service-slip/${visitId}`, {});
      toast.success(t('slipPrinted'));
      warnings.forEach((warning) => toast(warning));
    } catch (err) {
      toast.error(apiError(err, t('slipFailed')));
    }
  }

  /** Says what was done, with a way back: a wrong tap is easy on a busy desk. */
  function undoable(text: string, visit: { id: string; version: number }, lineId: string) {
    toast.success((shown) => (
      <span className="flex items-center gap-3">
        {text}
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            toast.dismiss(shown.id);
            void act({ method: 'post', url: `/appointments/${visit.id}/lines/${lineId}/undo`, body: { version: visit.version } });
          }}
        >
          {t('undo')}
        </Button>
      </span>
    ), { duration: 6000 });
  }

  const actions: CardActions = {
    start: (visit, line) => void act({
      method: 'post', url: `/appointments/${visit.id}/lines/${line.id}/start`, body: {}, start: { line },
      done: ({ appointment }) => {
        undoable(t('started', { name: line.name }), appointment, line.id);
        // One slip for the visit, when its first service begins.
        if (board?.slip_on_start && visit.lines.every((other) => other.status === 'pending')) void printSlip(visit.id);
      },
    }),
    finish: (visit, line) => void act({
      method: 'post', url: `/appointments/${visit.id}/lines/${line.id}/done`, body: {},
      done: ({ appointment }) => undoable(t('finished', { name: line.name }), appointment, line.id),
    }),
    arrived: (visit) => void act({
      method: 'patch', url: `/appointments/${visit.id}/status`, body: { status: 'arrived', version: visit.version },
    }),
    pay: (visit) => {
      const show = (id: number) => router.push(`/orders?ticket=${id}`);
      const ticket = visit.pay_order_id ?? visit.order_ids[visit.order_ids.length - 1];
      if (ticket) show(ticket);
      else void act({ method: 'post', url: `/appointments/${visit.id}/checkout`, body: {}, done: ({ order }) => show(order.id) });
    },
    slip: (visit) => void printSlip(visit.id),
    changed: () => void load(),
    open: (kind, visit) => setDialog({ kind, id: visit.id }),
  };

  const serverNow = now + (board?.offset ?? 0);
  const columns: { key: 'waiting' | 'in_service' | 'ready'; title: string; empty: string; icon: LucideIcon; visits: BoardVisit[] }[] = board ? [
    { key: 'waiting', title: t('waiting'), empty: t('noWaiting'), icon: Clock, visits: board.waiting },
    { key: 'in_service', title: to('status.in-service'), empty: t('noInService'), icon: Scissors, visits: board.in_service },
    { key: 'ready', title: t('readyToPay'), empty: t('noReady'), icon: Banknote, visits: board.ready },
  ] : [];
  const open = dialog && columns.flatMap((column) => column.visits).find((visit) => visit.id === dialog.id);

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <PageHeader title={t('title')}>
        <LiveNote live={live} />
        <bdi className="text-sm font-medium tabular-nums text-muted-foreground">{time(serverNow)}</bdi>
        <Link href="/appointments/?walkin=1" className={`${LINK} bg-primary text-primary-foreground hover:bg-primary-hover`}>
          <UserPlus aria-hidden="true" className="size-4" /> {t('walkIn')}
        </Link>
        <Link href="/appointments" className={`${LINK} border border-border bg-card hover:bg-secondary`}>
          <CalendarPlus aria-hidden="true" className="size-4" /> {t('appointment')}
        </Link>
      </PageHeader>

      {failed && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
          {tc('loadFailed')}
          <Button variant="outline" size="sm" onClick={() => void load()}>{ts('retry')}</Button>
        </div>
      )}

      {!board ? !failed && (
        <div role="status" aria-label={tc('loading')} className="grid gap-4 md:grid-cols-3">
          {[0, 1, 2].map((key) => <Skeleton key={key} className="h-64 rounded-2xl" />)}
        </div>
      ) : (
        <>
          <section aria-label={t('freeNow')} className="flex flex-wrap items-center gap-2 text-sm">
            <h2 className="font-semibold">{t('freeNow')}</h2>
            {board.free.length === 0 && <p className="text-muted-foreground">{t('nobodyFree')}</p>}
            <ul className="contents">
              {board.free.map((person) => (
                <li key={person.id} className="rounded-full bg-accent px-3 py-1 text-accent-foreground">
                  <span className="font-medium">{person.name}</span>
                  {person.until && <span> · {t('till', { time: time(person.until) })}</span>}
                  {person.next_client && <span> · {t('nextUp', { name: person.next_client })}</span>}
                </li>
              ))}
            </ul>
          </section>

          <div className="grid items-start gap-4 md:grid-cols-3">
            {columns.map((column) => (
              <section key={column.key} aria-labelledby={`board_${column.key}`} className="min-w-0 space-y-2 rounded-2xl bg-secondary/60 p-2">
                <div className="flex items-baseline justify-between gap-2 px-1">
                  <h2 id={`board_${column.key}`} className="font-semibold">{column.title} ({number(column.visits.length)})</h2>
                  {column.key === 'ready' && board.paid_count > 0 && <p className="text-xs text-muted-foreground">{t('paidCount', { count: number(board.paid_count) })}</p>}
                </div>
                {column.visits.length === 0 && <EmptyState icon={column.icon} text={column.empty} />}
                <ul className="space-y-2">
                  {column.visits.map((visit) => (
                    <VisitCard key={visit.id} visit={visit} column={column.key} today={board.today} now={serverNow} busy={busy} actions={actions} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </>
      )}

      {dialog && open && (
        <CardDialog key={`${dialog.kind}-${open.id}`} kind={dialog.kind} visit={open} staff={staff} products={products} busy={busy} act={act} onClose={() => setDialog(null)} />
      )}
      {patch && (
        <PatchTestDialog
          refusal={patch.refusal}
          send={async (skip) => {
            const { method, url, body, done } = patch.request;
            const { data } = await api[method](url, { ...body, patch_test: skip });
            await load();
            done?.(data);
          }}
          onClose={() => { setPatch(null); void load(); }}
        />
      )}
      {problem && (
        <ProblemDialog problem={problem} staff={staff} products={products} rooms={board?.resources ?? []} busy={busy} act={act} onClose={() => setProblem(null)} />
      )}
    </div>
  );
}
