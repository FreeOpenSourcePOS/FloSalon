'use client';

import { useCallback, useEffect, useState } from 'react';
import { Banknote, Pencil, Plus, Printer as PrinterIcon, RefreshCw, Search, SearchX, Star, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import { sendPrintJob, webUsbAvailable } from '@/lib/printing';
import type { CutMode, Printer, PrinterProfile } from '@/lib/types';
import { Badge, type Tone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Check, Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Notice } from '@/components/ui/notice';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { SwitchRow } from '@/components/ui/switch';

type Status = 'online' | 'offline' | 'unknown' | 'paper_out' | 'cover_open';

const STATUS_TONES: Record<Status, Tone> = { online: 'success', offline: 'danger', unknown: 'neutral', paper_out: 'warning', cover_open: 'warning' };

const EMPTY_FORM = {
  name: '', connection_type: 'usb', ip_address: '', port: '9100', usb_device_path: '', paper_width: '80mm', profile_id: '',
  columns: '', copies: '1', cut_mode: 'partial' as CutMode, cash_drawer_enabled: false,
};

/** A USB printer prints through a queue of the operating system, which has to be chosen first. */
const needsQueue = (printer: Printer) => printer.connection_type === 'usb' && !printer.usb_device_path;

export default function PrintersTab() {
  const t = useTranslations('printers');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { number } = useFormat();
  const [printers, setPrinters] = useState<Printer[] | null>(null);
  const [profiles, setProfiles] = useState<PrinterProfile[]>([]);
  const [statuses, setStatuses] = useState<Record<string, Status | 'checking'>>({});
  const [installed, setInstalled] = useState<{ name: string; driver_only: boolean }[]>([]);
  const [found, setFound] = useState<{ ip_address: string; port: number; name?: string }[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [editing, setEditing] = useState<Printer | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const set = (values: Partial<typeof form>) => setForm((current) => ({ ...current, ...values }));
  const tb = useTranslations('board');
  const [slipOnStart, setSlipOnStart] = useState(false);

  const checkStatus = useCallback(async (id: string) => {
    setStatuses((current) => ({ ...current, [id]: 'checking' }));
    const status = await api.get(`/printers/${id}/status`).then((res) => res.data.status as Status).catch(() => 'unknown' as const);
    setStatuses((current) => ({ ...current, [id]: status }));
  }, []);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/printers');
      const list = data.printers as Printer[];
      setPrinters(list);
      for (const printer of list) if (printer.connection_type !== 'webusb' && !needsQueue(printer)) void checkStatus(printer.id);
    } catch (err) {
      setPrinters((current) => current ?? []);
      toast.error(apiError(err, tc('loadFailed')));
    }
  }, [apiError, tc, checkStatus]);

  const detect = useCallback(() => {
    api.get('/printers/detect').then((res) => setInstalled(res.data.printers)).catch(() => {});
  }, []);

  useEffect(() => {
    void load();
    detect();
    api.get('/printers/profiles').then((res) => setProfiles(res.data.profiles)).catch(() => {});
  }, [load, detect]);

  useEffect(() => {
    // Not found until it is turned on once, which means off.
    api.get('/settings/slip_on_start').then((res) => setSlipOnStart(res.data.setting.value === 'true')).catch(() => {});
  }, []);

  const profile = profiles.find((entry) => entry.id === form.profile_id);
  const driverOnly = new Set(installed.filter((entry) => entry.driver_only).map((entry) => entry.name));
  // Queues that cannot print receipts go last.
  const queues = [...new Set([...installed.map((entry) => entry.name), form.usb_device_path].filter(Boolean))]
    .sort((a, b) => Number(driverOnly.has(a)) - Number(driverOnly.has(b)));

  function openForm(printer: Printer | null, preset: Partial<typeof EMPTY_FORM> = {}) {
    setEditing(printer);
    setForm(printer ? {
      name: printer.name, connection_type: printer.connection_type, ip_address: printer.ip_address || '', port: String(printer.port || 9100),
      usb_device_path: printer.usb_device_path || '', paper_width: printer.paper_width, profile_id: printer.profile_id || '',
      columns: printer.columns ? String(printer.columns) : '', copies: String(printer.copies || 1), cut_mode: printer.cut_mode || 'partial',
      cash_drawer_enabled: printer.cash_drawer_enabled === 1,
    } : { ...EMPTY_FORM, ...preset });
    detect();
    setOpen(true);
  }

  function chooseProfile(id: string) {
    const next = profiles.find((entry) => entry.id === id);
    set({ profile_id: id, columns: '', ...(next ? { cut_mode: next.cut, cash_drawer_enabled: form.cash_drawer_enabled && next.drawer } : {}) });
  }

  async function savePrinter(e: React.FormEvent) {
    e.preventDefault();
    const payload = {
      ...form,
      ip_address: form.connection_type === 'network' ? form.ip_address.trim() : null,
      port: Number(form.port) || 9100,
      usb_device_path: form.connection_type === 'usb' ? form.usb_device_path : null,
      profile_id: form.profile_id || null,
      columns: form.columns ? Number(form.columns) : null,
      copies: Number(form.copies) || 1,
    };
    try {
      if (editing) await api.put(`/printers/${editing.id}`, payload);
      else await api.post('/printers', payload);
      toast.success(tc('saved'));
      setOpen(false);
      void load();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
  }

  async function run(work: () => Promise<unknown>, success: string, failure: string) {
    try {
      await work();
      toast.success(success);
    } catch (err) {
      toast.error(apiError(err, failure));
    }
  }

  const send = (path: string, success: string) => run(async () => {
    const { warnings } = await sendPrintJob(path);
    for (const warning of warnings) toast(warning, { duration: 8000 });
  }, success, t('noResponse'));

  async function remove(printer: Printer) {
    if (!confirm(t('confirmDelete', { name: printer.name }))) return;
    await run(() => api.delete(`/printers/${printer.id}`), t('removed'), tc('saveFailed'));
    void load();
  }

  async function makeDefault(printer: Printer) {
    await run(() => api.post(`/printers/${printer.id}/set-default`), tc('saved'), tc('saveFailed'));
    void load();
  }

  async function changeSlipOnStart(on: boolean) {
    setSlipOnStart(on);
    try {
      await api.put('/settings/slip_on_start', { value: String(on) });
      toast.success(tc('saved'));
    } catch (err) {
      setSlipOnStart(!on);
      toast.error(apiError(err, tc('saveFailed')));
    }
  }

  async function discover() {
    setSearching(true);
    try {
      const { data } = await api.get('/printers/discover');
      setFound(data.printers);
    } catch (err) {
      toast.error(apiError(err, tc('loadFailed')));
    } finally {
      setSearching(false);
    }
  }

  const connectionLabel = { usb: t('connectionUsb'), network: t('connectionNetwork'), webusb: t('connectionWebUsb') };

  return (
    <div className="space-y-5">
      <Section
        icon={PrinterIcon}
        color="blue"
        title={t('title')}
        action={(
          <>
            <Button variant="outline" size="sm" onClick={discover} disabled={searching}>
              <Search className="size-4" /> {searching ? t('searching') : t('discover')}
            </Button>
            <Button size="sm" onClick={() => openForm(null)}><Plus className="size-4" /> {t('add')}</Button>
          </>
        )}
      >
        {!printers && <Skeleton className="m-5 h-24" />}
        {printers?.length === 0 && <EmptyState icon={PrinterIcon} text={t('empty')} className="min-h-52" />}
        <ul className="divide-y divide-border">
          {printers?.map((p) => {
            const status = statuses[p.id];
            const unset = needsQueue(p);
            return (
              <li key={p.id} className="space-y-3 px-5 py-4 text-sm">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <div className="min-w-48 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{p.name}</span>
                      {p.is_default === 1 && <Badge tone="accent">{t('default')}</Badge>}
                      {status && !unset && <Badge tone={status === 'checking' ? 'neutral' : STATUS_TONES[status]}>{t(`status.${status}`)}</Badge>}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {connectionLabel[p.connection_type]}
                      {p.connection_type === 'network' && <> · <bdi>{`${p.ip_address}:${p.port}`}</bdi></>}
                      {p.usb_device_path && <> · <bdi>{p.usb_device_path}</bdi></>}
                      {' · '}<bdi>{p.paper_width}</bdi>
                      {p.effective_columns && ` · ${t('columnCount', { cols: number(p.effective_columns) })}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    {!unset && <Button variant="outline" size="sm" className="me-1" onClick={() => send(`/printers/${p.id}/test`, t('testSent'))}>{t('test')}</Button>}
                    {!unset && p.cash_drawer_enabled === 1 && <IconButton icon={Banknote} label={t('openDrawer')} name={p.name} onClick={() => send(`/printers/${p.id}/open-drawer`, t('drawerSent'))} />}
                    {!unset && p.connection_type !== 'webusb' && <IconButton icon={RefreshCw} label={t('checkStatus')} name={p.name} onClick={() => void checkStatus(p.id)} />}
                    {p.is_default !== 1 && <IconButton icon={Star} label={t('makeDefault')} name={p.name} onClick={() => makeDefault(p)} />}
                    <IconButton icon={Pencil} label={tc('edit')} name={p.name} onClick={() => openForm(p)} />
                    <IconButton icon={Trash2} label={tc('remove')} name={p.name} destructive onClick={() => remove(p)} />
                  </div>
                </div>
                {unset && (
                  <Notice>
                    <span className="min-w-0 flex-1">{t('queueMissing')}</span>
                    <Button size="sm" onClick={() => openForm(p)}>{t('choosePrinter')}</Button>
                  </Notice>
                )}
              </li>
            );
          })}
        </ul>
        <div className="border-t border-border px-5 py-4">
          <SwitchRow id="slip_on_start" label={tb('slipOnStart')} hint={tb('slipOnStartHint')} checked={slipOnStart} onChange={changeSlipOnStart} />
        </div>
        <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">{t('latinOnly')}</p>
      </Section>

      {found && (
        <Section icon={Search} color="violet" title={t('foundTitle')}>
          {found.length === 0 && <EmptyState icon={SearchX} text={t('foundNone')} className="min-h-40" />}
          <ul className="divide-y divide-border">
            {found.map((entry) => (
              <li key={`${entry.ip_address}:${entry.port}`} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                <bdi>{entry.name ? `${entry.name} · ` : ''}{entry.ip_address}:{entry.port}</bdi>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => openForm(null, { name: entry.name || entry.ip_address, connection_type: 'network', ip_address: entry.ip_address, port: String(entry.port) })}
                >
                  {tc('add')}
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title={editing ? t('edit') : t('add')}>
        <form onSubmit={savePrinter} className="space-y-4">
          <Field label={t('connection')} htmlFor="printer_connection">
            <Select id="printer_connection" value={form.connection_type} onChange={(e) => set({ connection_type: e.target.value })}>
              <option value="usb">{t('connectionUsb')}</option>
              <option value="network">{t('connectionNetwork')}</option>
              {(webUsbAvailable() || form.connection_type === 'webusb') && <option value="webusb">{t('connectionWebUsb')}</option>}
            </Select>
          </Field>
          {form.connection_type === 'usb' && (
            <Field label={t('installedPrinter')} htmlFor="printer_queue" hint={queues.length === 0 ? t('installedNone') : undefined}>
              <Select id="printer_queue" value={form.usb_device_path} onChange={(e) => set({ usb_device_path: e.target.value, name: form.name || e.target.value })} required>
                <option value="">{t('choosePrinter')}</option>
                {queues.map((name) => <option key={name} value={name}>{name}</option>)}
              </Select>
            </Field>
          )}
          {form.connection_type === 'usb' && driverOnly.has(form.usb_device_path) && <Notice>{t('driverOnly')}</Notice>}
          {form.connection_type === 'network' && (
            <div className="grid grid-cols-3 gap-3">
              <Field label={t('ipAddress')} htmlFor="printer_ip" className="col-span-2">
                <Input id="printer_ip" dir="ltr" placeholder="192.168.1.100" value={form.ip_address} onChange={(e) => set({ ip_address: e.target.value })} required />
              </Field>
              <Field label={t('port')} htmlFor="printer_port">
                <Input id="printer_port" type="number" min={1} max={65535} value={form.port} onChange={(e) => set({ port: e.target.value })} required />
              </Field>
            </div>
          )}
          <Field label={tc('name')} htmlFor="printer_name">
            <Input id="printer_name" value={form.name} onChange={(e) => set({ name: e.target.value })} required maxLength={128} />
          </Field>
          <Field label={t('profile')} htmlFor="printer_profile">
            <Select id="printer_profile" value={form.profile_id} onChange={(e) => chooseProfile(e.target.value)}>
              <option value="">{t('profileGeneric')}</option>
              {profiles.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('paperSize')} htmlFor="printer_paper">
              <Select id="printer_paper" value={form.paper_width} onChange={(e) => set({ paper_width: e.target.value })}>
                <option value="80mm">80 mm</option>
                <option value="58mm">58 mm</option>
              </Select>
            </Field>
            <Field label={t('columns')} htmlFor="printer_columns" hint={profile ? t('columnsDefault', { count: number(profile.columns[form.paper_width]) }) : t('columnsAuto')}>
              <Input id="printer_columns" type="number" min={24} max={64} value={form.columns} onChange={(e) => set({ columns: e.target.value })} />
            </Field>
            <Field label={t('copies')} htmlFor="printer_copies">
              <Input id="printer_copies" type="number" min={1} max={5} value={form.copies} onChange={(e) => set({ copies: e.target.value })} required />
            </Field>
            <Field label={t('cut')} htmlFor="printer_cut">
              <Select id="printer_cut" value={form.cut_mode} onChange={(e) => set({ cut_mode: e.target.value as CutMode })}>
                <option value="partial">{t('cutPartial')}</option>
                <option value="full">{t('cutFull')}</option>
                <option value="none">{t('cutNone')}</option>
              </Select>
            </Field>
          </div>
          <Check id="printer_drawer" label={t('drawer')} checked={form.cash_drawer_enabled} disabled={profile?.drawer === false} onChange={(cash_drawer_enabled) => set({ cash_drawer_enabled })} />
          <Button type="submit" size="lg" className="w-full">{tc('save')}</Button>
        </form>
      </Modal>

      <p className="text-xs text-muted-foreground" dir="ltr">Printer profiles from escpos-printer-db (CC BY 4.0)</p>
    </div>
  );
}
