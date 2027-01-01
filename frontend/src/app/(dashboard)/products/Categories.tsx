'use client';

/** Service categories: their order, names, whether they are offered and whether they need a patch test. */
import { ArrowDown, ArrowUp, Pencil, Plus, Tags, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { DEFAULT_PATCH_TEST_VALID_DAYS, DEFAULT_PATCH_TEST_WAIT_HOURS, type CategoryPatchTest } from '@shared/client-types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Check, Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Select } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Category } from '@/lib/types';

type Row = Category & CategoryPatchTest & { service_count: number; product_count: number };
type View = { kind: 'list' } | { kind: 'form'; row: Row | null } | { kind: 'delete'; row: Row };

/** `onChanged` is called after every save, as the services show their category. */
export function Categories({ onChanged }: { onChanged: () => void }) {
  const t = useTranslations('categories');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}><Tags aria-hidden="true" className="size-4" /> {t('title')}</Button>
      <Modal open={open} onClose={() => setOpen(false)} title={t('title')}>
        <Content onChanged={onChanged} />
      </Modal>
    </>
  );
}

function Content({ onChanged }: { onChanged: () => void }) {
  const tc = useTranslations('common');
  const ts = useTranslations('schedule');
  const apiError = useApiError();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState<View>({ kind: 'list' });
  /** The id of the button in the list that gets the focus. */
  const [focus, setFocus] = useState('category_add');

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setRows((await api.get('/categories')).data.categories);
    } catch (err) {
      setFailed(true);
      toast.error(apiError(err, tc('loadFailed')));
    }
  }, [apiError, tc]);

  useEffect(() => { void load(); }, [load]);

  // Also after a move, which takes the focus off the button that moved.
  useEffect(() => {
    if (view.kind === 'list') document.getElementById(focus)?.focus();
  }, [view, rows, focus]);

  const back = (to: string) => { setFocus(to); setView({ kind: 'list' }); };
  const reload = async () => {
    await load();
    onChanged();
  };
  const saved = async (to: string) => {
    await reload();
    back(to);
  };

  if (failed) return <Button variant="outline" onClick={() => void load()}>{ts('retry')}</Button>;
  if (!rows) return <Skeleton className="h-32 rounded-xl" />;
  if (view.kind === 'form') {
    const to = view.row ? `category_edit_${view.row.id}` : 'category_add';
    return <CategoryForm row={view.row} rows={rows} onBack={() => back(to)} onSaved={() => saved(to)} />;
  }
  if (view.kind === 'delete') {
    // The row as last read, so that a refused delete shows what came to use it.
    const row = rows.find((one) => one.id === view.row.id) ?? view.row;
    return <DeleteForm row={row} rows={rows} onBack={() => back(`category_delete_${row.id}`)} onSaved={() => saved('category_add')} onRefused={load} />;
  }
  return <List rows={rows} setView={setView} setFocus={setFocus} onMoved={reload} />;
}

/** How many services, and products where there are any. */
function useUses() {
  const t = useTranslations('categories');
  const { number } = useFormat();
  return (row: Row) => [
    t('services', { count: number(row.service_count) }),
    ...(row.product_count > 0 ? [t('products', { count: number(row.product_count) })] : []),
  ];
}

function List({ rows, setView, setFocus, onMoved }: {
  rows: Row[]; setView: (view: View) => void; setFocus: (id: string) => void; onMoved: () => Promise<void>;
}) {
  const t = useTranslations('categories');
  const tcl = useTranslations('clients');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const uses = useUses();
  const [busy, setBusy] = useState(false);

  async function move(from: number, by: -1 | 1, button: string) {
    if (busy || !rows[from + by]) return;
    const order = [...rows];
    [order[from], order[from + by]] = [order[from + by], order[from]];
    setBusy(true);
    setFocus(button);
    try {
      // Categories made earlier may share a number, so each gets its place in the list.
      for (const [index, row] of order.entries()) {
        if (row.sort_order !== index) await api.put(`/categories/${row.id}`, { sort_order: index });
      }
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
    }
    await onMoved();
    setBusy(false);
  }

  return (
    <div className="space-y-3">
      {!rows.length && <p className="text-sm">{tcl('noCategories')}</p>}
      {!!rows.length && (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {rows.map((row, index) => (
            <li key={row.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <div className="min-w-0 flex-1 basis-40">
                <p className="break-words font-medium">
                  {row.name} {!row.is_active && <Badge>{tc('inactive')}</Badge>}
                </p>
                <p className="text-xs text-muted-foreground">
                  {[...uses(row), ...(row.patch_test_valid_days ? [tcl('needsTest')] : [])].join(' · ')}
                </p>
              </div>
              <div className="ms-auto flex">
                <IconButton id={`category_up_${row.id}`} icon={ArrowUp} label={t('up')} name={row.name} className="aria-disabled:opacity-40"
                  aria-disabled={index === 0} onClick={() => void move(index, -1, `category_up_${row.id}`)} />
                <IconButton id={`category_down_${row.id}`} icon={ArrowDown} label={t('down')} name={row.name} className="aria-disabled:opacity-40"
                  aria-disabled={index === rows.length - 1} onClick={() => void move(index, 1, `category_down_${row.id}`)} />
                <IconButton id={`category_edit_${row.id}`} icon={Pencil} label={tc('edit')} name={row.name} onClick={() => setView({ kind: 'form', row })} />
                <IconButton id={`category_delete_${row.id}`} icon={Trash2} label={tc('delete')} name={row.name} destructive onClick={() => setView({ kind: 'delete', row })} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <Button id="category_add" variant="outline" onClick={() => setView({ kind: 'form', row: null })}>
        <Plus aria-hidden="true" className="size-4" /> {t('add')}
      </Button>
    </div>
  );
}

function CategoryForm({ row, rows, onBack, onSaved }: { row: Row | null; rows: Row[]; onBack: () => void; onSaved: () => Promise<void> }) {
  const t = useTranslations('categories');
  const tcl = useTranslations('clients');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [name, setName] = useState(row?.name ?? '');
  const [active, setActive] = useState(row ? !!row.is_active : true);
  const [needed, setNeeded] = useState(!!row?.patch_test_valid_days);
  const [days, setDays] = useState(String(row?.patch_test_valid_days ?? DEFAULT_PATCH_TEST_VALID_DAYS));
  const [hours, setHours] = useState(String(row?.patch_test_wait_hours ?? DEFAULT_PATCH_TEST_WAIT_HOURS));
  const [busy, setBusy] = useState(false);
  const key = (text: string) => text.trim().toLocaleLowerCase();
  const taken = key(name) !== key(row?.name ?? '') && rows.some((other) => other.id !== row?.id && key(other.name) === key(name));

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    const body = {
      name: name.trim(), is_active: active,
      patch_test_valid_days: needed ? Number(days) : null,
      patch_test_wait_hours: needed ? Number(hours) : null,
    };
    try {
      if (row) await api.put(`/categories/${row.id}`, body);
      else await api.post('/categories', body);
      toast.success(tc('saved'));
      await onSaved();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <h3 className="font-semibold">{row ? t('edit') : t('add')}</h3>
      <Field label={tc('name')} htmlFor="category_name">
        <Input id="category_name" required autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} problem={taken ? t('exists') : undefined} early />
      </Field>
      <div>
        <Check id="category_active" label={tc('active')} checked={active} onChange={setActive} />
        <p className="mt-1 text-xs text-muted-foreground">{t('onHint')}</p>
      </div>
      <Check id="category_patch" label={tcl('needsTest')} checked={needed} onChange={setNeeded} />
      {needed && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label={tcl('validDays')} htmlFor="category_days">
              <Input id="category_days" type="number" min={1} max={3650} step={1} required value={days} onChange={(e) => setDays(e.target.value)} />
            </Field>
            <Field label={tcl('waitHours')} htmlFor="category_hours">
              <Input id="category_hours" type="number" min={0} max={720} step={1} required value={hours} onChange={(e) => setHours(e.target.value)} />
            </Field>
          </div>
          <p className="text-xs text-muted-foreground">{tcl('rulesHint')}</p>
        </>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onBack}>{tc('back')}</Button>
        <Button type="submit" disabled={busy}>{tc('save')}</Button>
      </div>
    </form>
  );
}

function DeleteForm({ row, rows, onBack, onSaved, onRefused }: {
  row: Row; rows: Row[]; onBack: () => void; onSaved: () => Promise<void>; onRefused: () => Promise<void>;
}) {
  const t = useTranslations('categories');
  const tcl = useTranslations('clients');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const uses = useUses();
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const used = row.service_count + row.product_count > 0;
  const others = rows.filter((other) => other.id !== row.id);
  const possible = !used || others.length > 0;

  async function remove(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.delete(`/categories/${row.id}`, { params: used ? { move_to: target } : {} });
      toast.success(tc('saved'));
      await onSaved();
    } catch (err) {
      toast.error(apiError(err, tc('saveFailed')));
      await onRefused();
      setBusy(false);
    }
  }

  return (
    <form onSubmit={remove} className="space-y-4">
      <h3 className="break-words font-semibold">{t('deleteTitle', { name: row.name })}</h3>
      {used && (
        <>
          <p className="text-sm">{uses(row).join(' · ')}</p>
          <p className="text-sm">{others.length ? t('inUse') : t('noOther')}</p>
          {others.length > 0 && (
            <Field label={t('moveTo')} htmlFor="category_target">
              <Select id="category_target" required autoFocus value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">{tcl('chooseCategory')}</option>
                {others.map((other) => <option key={other.id} value={other.id}>{other.name}</option>)}
              </Select>
            </Field>
          )}
        </>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" autoFocus={!used || !others.length} onClick={onBack}>{tc('back')}</Button>
        {possible && <Button type="submit" variant="destructive" disabled={busy}>{used ? t('moveDelete') : tc('delete')}</Button>}
      </div>
    </form>
  );
}
