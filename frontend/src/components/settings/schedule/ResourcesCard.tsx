'use client';

import { Armchair, Pencil, Plus, Trash2 } from 'lucide-react';
import { isAxiosError } from 'axios';
import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { RESOURCE_KINDS, type ResourceKind } from '@shared/scheduling-types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Section } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Check, Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Notice } from '@/components/ui/notice';
import { Select } from '@/components/ui/select';
import { useApiError } from '@/hooks/useApiError';
import { useFormat } from '@/hooks/useFormat';
import api from '@/lib/api';
import type { Saved, Schedule } from './shared';

type Resource = Schedule['resources'][number];

export default function ResourcesCard({ data, onSaved }: { data: Schedule; onSaved: Saved }) {
  const t = useTranslations('schedule');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const { number } = useFormat();
  /** `null` is closed; `'new'` adds one. */
  const [editing, setEditing] = useState<Resource | 'new' | null>(null);

  async function remove(resource: Resource) {
    if (!confirm(t('confirmDelete', { name: resource.name }))) return;
    try {
      const { data: result } = await api.delete(`/schedule/resources/${resource.id}`);
      if (result.switched_off) toast(t('switchedOff'));
      onSaved(result.affected);
    } catch (error) {
      toast.error(apiError(error, tc('saveFailed')));
    }
  }

  return (
    <Section icon={Armchair} color="accent" title={t('resources')}
      action={<Button size="sm" onClick={() => setEditing('new')}><Plus aria-hidden="true" className="size-4" /> {tc('add')}</Button>}>
      {!data.resources.length ? <EmptyState icon={Armchair} text={t('noResources')} /> : (
        <ul>
          {data.resources.map((resource) => (
            <li key={resource.id} className="flex items-center gap-2 border-b border-border px-5 py-2.5 text-sm last:border-b-0">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
                <span className="min-w-40 break-words font-medium">{resource.name}</span>
                <span className="text-muted-foreground">
                  {[t(resource.kind), resource.group_name, t('capacityShort', { count: number(resource.capacity) })].join(' · ')}
                </span>
                {!resource.is_active && <Badge tone="neutral">{t('off')}</Badge>}
              </div>
              <IconButton icon={Pencil} label={tc('edit')} name={resource.name} onClick={() => setEditing(resource)} />
              <IconButton icon={Trash2} label={tc('delete')} name={resource.name} destructive onClick={() => remove(resource)} />
            </li>
          ))}
        </ul>
      )}
      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing === 'new' ? t('addResource') : t('editResource')}>
        {editing && (
          <ResourceForm resource={editing === 'new' ? null : editing} groups={[...new Set(data.resources.map((row) => row.group_name))]}
            onStale={() => onSaved()} onSaved={(affected) => { setEditing(null); onSaved(affected); }} />
        )}
      </Modal>
    </Section>
  );
}

function ResourceForm({ resource, groups, onSaved, onStale }: {
  resource: Resource | null; groups: string[]; onSaved: Saved; onStale: () => void;
}) {
  const t = useTranslations('schedule');
  const tc = useTranslations('common');
  const apiError = useApiError();
  const [form, setForm] = useState({
    name: resource?.name ?? '',
    kind: resource?.kind ?? ('chair' as ResourceKind),
    group_name: resource?.group_name ?? '',
    capacity: String(resource?.capacity ?? 1),
    is_active: resource?.is_active ?? true,
  });
  const [version, setVersion] = useState(resource?.version);
  const [theirs, setTheirs] = useState<Resource | null>(null);
  const [saving, setSaving] = useState(false);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    const body = { ...form, capacity: Number(form.capacity), version };
    try {
      const { data } = resource ? await api.put(`/schedule/resources/${resource.id}`, body) : await api.post('/schedule/resources', body);
      toast.success(tc('saved'));
      onSaved(data.affected);
    } catch (error) {
      if (isAxiosError(error) && error.response?.data?.code === 'stale') {
        // What was typed stays; the next save goes over theirs.
        const current = error.response.data.current as Resource;
        setTheirs(current);
        setVersion(current.version);
        onStale();
      } else {
        toast.error(apiError(error, tc('saveFailed')));
      }
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      {theirs && (
        <Notice role="status">
          <span className="min-w-0 flex-1">
            {t('stale', {
              summary: [theirs.name, t(theirs.kind), theirs.group_name, t('capacityShort', { count: theirs.capacity }), theirs.is_active ? '' : t('off')]
                .filter(Boolean).join(', '),
            })}
          </span>
        </Notice>
      )}
      <Field label={tc('name')} htmlFor="resource_name">
        <Input id="resource_name" value={form.name} required maxLength={100} onChange={(event) => setForm({ ...form, name: event.target.value })} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('kind')} htmlFor="resource_kind">
          <Select id="resource_kind" value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value as ResourceKind })}>
            {RESOURCE_KINDS.map((kind) => <option key={kind} value={kind}>{t(kind)}</option>)}
          </Select>
        </Field>
        <Field label={t('capacity')} htmlFor="resource_capacity">
          <Input id="resource_capacity" type="number" min={1} max={100} step={1} required value={form.capacity}
            onChange={(event) => setForm({ ...form, capacity: event.target.value })} />
        </Field>
      </div>
      <Field label={t('group')} htmlFor="resource_group" hint={t('groupHint')}>
        <Input id="resource_group" list="resource_groups" value={form.group_name} maxLength={100}
          onChange={(event) => setForm({ ...form, group_name: event.target.value })} />
        <datalist id="resource_groups">{groups.map((group) => <option key={group} value={group} />)}</datalist>
      </Field>
      {resource && <Check id="resource_active" label={t('bookable')} checked={form.is_active} onChange={(is_active) => setForm({ ...form, is_active })} />}
      <Button type="submit" size="lg" className="w-full" disabled={saving}>{tc('save')}</Button>
    </form>
  );
}
