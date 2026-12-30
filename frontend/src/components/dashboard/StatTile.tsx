'use client';

import { ArrowDownRight, ArrowUpRight, Minus, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { useFormat } from '@/hooks/useFormat';
import { cn } from '@/lib/utils';
import { IconTile, type TileColor } from '@/components/ui/icon-tile';
import { Skeleton } from '@/components/ui/skeleton';

/** Light mode tints the whole card; dark mode keeps the colour to the icon. */
const TINTS: Partial<Record<TileColor, string>> = {
  emerald: 'border-emerald-200 bg-emerald-50/70',
  blue: 'border-blue-200 bg-blue-50/70',
  amber: 'border-amber-200 bg-amber-50/70',
  violet: 'border-violet-200 bg-violet-50/70',
};

export function StatTile({ icon, color, label, value, note, change }: {
  icon: LucideIcon;
  color: TileColor;
  label: string;
  /** null while loading. */
  value: string | null;
  note?: string;
  /** This value and that of the same day last week. */
  change?: { now: number; before: number };
}) {
  return (
    <div className={cn('min-w-0 rounded-2xl border p-4 shadow-sm xl:p-5 dark:border-border dark:bg-card', TINTS[color])}>
      <div className="flex items-start justify-between gap-3">
        <span className="text-sm font-medium text-muted-foreground">{label}</span>
        <IconTile icon={icon} color={color} />
      </div>
      {value === null ? <Skeleton className="mt-3 h-9 w-28" /> : <p className="mt-2 truncate text-2xl font-bold xl:text-3xl tabular-nums tracking-tight" title={value}>{value}</p>}
      <div className="mt-3 min-h-5 space-y-1 text-xs font-medium text-muted-foreground">
        {change && <Change {...change} />}
        {note && <p>{note}</p>}
      </div>
    </div>
  );
}

function Change({ now, before }: { now: number; before: number }) {
  const t = useTranslations('dashboard');
  const { number } = useFormat();
  const percent = before > 0 ? Math.round(((now - before) / before) * 100) : 0;
  const up = before > 0 ? percent > 0 : now > 0;
  const Icon = up ? ArrowUpRight : percent < 0 ? ArrowDownRight : Minus;
  return (
    <p className="flex items-start gap-1">
      <Icon aria-hidden="true" className={cn('size-4 shrink-0', up ? 'text-emerald-700 dark:text-emerald-300' : percent < 0 && 'text-destructive')} />
      <span>
        {percent !== 0 ? t('changeVsLastWeek', { percent: `\u200E${percent > 0 ? '+' : '−'}${number(Math.abs(percent))}` }) : up ? t('newVsLastWeek') : t('sameAsLastWeek')}
      </span>
    </p>
  );
}
