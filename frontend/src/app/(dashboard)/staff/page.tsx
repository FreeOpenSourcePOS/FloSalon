'use client';

import axios from 'axios';
import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Pencil, Plus, Trash2, UserRoundCheck, UserRoundX, UsersRound } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Category, Product, StaffMember } from '@/lib/types';
import { useCan } from '@/store/auth';
import { LeaveForm } from '@/components/staff/LeaveForm';
import { PersonForm } from '@/components/staff/PersonForm';
import { SignInForm } from '@/components/staff/SignInForm';
import { Person } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/data-table';
import { IconButton } from '@/components/ui/icon-button';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import { SearchInput } from '@/components/ui/search-input';
import { Segmented } from '@/components/ui/segmented';

/** What the dialog shows, and about whom. */
type Dialog =
  | { view: 'add' }
  | { view: 'details' | 'signIn' | 'leave' | 'delete'; member: StaffMember };

export default function StaffPage() {
  const t = useTranslations('staff');
  const tc = useTranslations('common');
  const tr = useTranslations('roles');
  const tp = useTranslations('products');
  const tb = useTranslations('backup');
  const apiError = useApiError();
  const { date } = useFormat();
  const canManageOwners = useCan('staff.privileged.manage');
  const [staff, setStaff] = useState<StaffMember[] | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/staff', { params: search.trim() ? { search: search.trim() } : {} });
      setStaff(data.staff);
    } catch (err) {
      setStaff((current) => current ?? []);
      toast.error(apiError(err, tc('loadFailed')));
    }
  }, [search, apiError, tc]);

  useEffect(() => {
    const timer = setTimeout(load, search ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, search]);

  useEffect(() => {
    Promise.all([api.get('/categories'), api.get('/products', { params: { active: 'true', kind: 'service' } })])
      .then(([categoryRes, productRes]) => {
        setCategories(categoryRes.data.categories);
        setProducts(productRes.data.products);
      })
      .catch((err) => toast.error(apiError(err, tc('loadFailed'))));
  }, [apiError, tc]);

  const saved = () => { close(); void load(); };

  async function act(request: () => Promise<unknown>, done: string) {
    try {
      await request();
      toast.success(done);
      saved();
    } catch (err) {
      const history = axios.isAxiosError(err) && err.response?.data?.code === 'history';
      toast.error(history ? t('hasHistory') : apiError(err, tc('saveFailed')));
      close();
      void load();
    }
  }

  const services = (person: StaffMember) => {
    if (!person.does_services) return t('noServices');
    const names = categories.filter((category) => person.category_ids?.includes(category.id)).map((category) => category.name);
    return names.join(', ') || t('allCategories');
  };

  const member = dialog && dialog.view !== 'add' ? dialog.member : null;
  const title = !dialog ? '' : dialog.view === 'add' ? t('add')
    : dialog.view === 'leave' ? t('markLeft') : dialog.view === 'delete' ? tc('delete') : member!.name;

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <PageHeader title={t('title')}>
        <Button onClick={() => setDialog({ view: 'add' })}><Plus className="size-4" /> {t('add')}</Button>
      </PageHeader>
      <SearchInput label={t('search')} value={search} onChange={setSearch} className="max-w-md" />

      <DataTable
        loading={!staff}
        empty={staff?.length === 0}
        icon={UsersRound}
        emptyText={tc('noResults')}
        columns={[{ label: tc('name') }, { label: tc('phone') }, { label: t('categories') }, { label: t('signIn') }, { label: tc('status') }, { label: '' }]}
      >
        {staff?.map((person) => {
          const mayChange = person.role !== 'owner' || canManageOwners;
          return (
            <tr key={person.id}>
              <td>
                <span className="flex items-center gap-2">
                  <span aria-hidden="true" className="h-8 w-1 shrink-0 rounded-full bg-primary" style={person.colour ? { backgroundColor: person.colour } : undefined} />
                  <Person name={person.name} note={person.job_title} />
                </span>
              </td>
              <td className="whitespace-nowrap tabular-nums"><bdi dir="ltr">{person.phone || '—'}</bdi></td>
              <td className="text-muted-foreground">{services(person)}</td>
              <td className="whitespace-nowrap">
                {person.sign_in ? (
                  <>
                    <Badge tone="success">{t('canSignIn')}</Badge>
                    <span className="ms-2 text-xs text-muted-foreground">{tr(person.role)}{person.has_pin && ' · PIN'}</span>
                  </>
                ) : <Badge>{t('cannotSignIn')}</Badge>}
              </td>
              <td className="whitespace-nowrap">
                <Badge tone={person.left_on ? 'neutral' : 'success'}>{person.left_on ? t('left', { date: date(person.left_on) }) : tc('active')}</Badge>
              </td>
              <td className="whitespace-nowrap text-end">
                {mayChange && (
                  <>
                    <IconButton icon={Pencil} label={tc('edit')} name={person.name} onClick={() => setDialog({ view: 'details', member: person })} />
                    <IconButton icon={KeyRound} label={t('signIn')} name={person.name} onClick={() => setDialog({ view: 'signIn', member: person })} />
                    {person.left_on
                      ? <IconButton icon={UserRoundCheck} label={t('return')} name={person.name} onClick={() => act(() => api.post(`/staff/${person.id}/return`, { version: person.version }), t('returned', { name: person.name }))} />
                      : <IconButton icon={UserRoundX} label={t('markLeft')} name={person.name} onClick={() => setDialog({ view: 'leave', member: person })} />}
                    <IconButton icon={Trash2} label={tc('delete')} name={person.name} destructive onClick={() => setDialog({ view: 'delete', member: person })} />
                  </>
                )}
              </td>
            </tr>
          );
        })}
      </DataTable>

      <Modal open={!!dialog} onClose={close} title={title}>
        {member && (dialog!.view === 'details' || dialog!.view === 'signIn') && (
          <Segmented
            label={member.name}
            value={dialog!.view}
            onChange={(view) => setDialog({ view, member })}
            options={[{ value: 'details', label: tp('details') }, { value: 'signIn', label: t('signIn') }]}
            className="mb-4 w-full"
          />
        )}
        {(dialog?.view === 'add' || dialog?.view === 'details') && (
          <PersonForm
            key={member?.id ?? 'new'}
            member={member}
            categories={categories}
            products={products}
            titles={(staff ?? []).flatMap((person) => (person.job_title ? [person.job_title] : []))}
            onSaved={saved}
          />
        )}
        {dialog?.view === 'signIn' && <SignInForm key={dialog.member.id} member={dialog.member} onSaved={saved} />}
        {dialog?.view === 'leave' && <LeaveForm key={dialog.member.id} member={dialog.member} onSaved={saved} />}
        {dialog?.view === 'delete' && (
          <div className="space-y-4">
            <p className="text-sm">{t('deleteText', { name: dialog.member.name })}</p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={close}>{tb('cancel')}</Button>
              <Button variant="destructive" onClick={() => act(() => api.delete(`/staff/${dialog.member.id}`), tc('done'))}>{tc('delete')}</Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
