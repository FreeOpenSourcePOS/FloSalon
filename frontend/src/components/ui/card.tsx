import type { LucideIcon } from 'lucide-react';
import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { IconTile, type TileColor } from '@/components/ui/icon-tile';

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('rounded-2xl border border-border bg-card text-card-foreground shadow-sm', className)} {...props} />;
}

export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('border-b border-border px-5 py-4', className)} {...props} />;
}

export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return <h3 className={cn('text-base font-semibold', className)} {...props} />;
}

export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('p-5', className)} {...props} />;
}

/** A card with an icon beside its title and room for a link or button at the end. */
export function Section({ icon, color, title, action, className, children }: {
  icon: LucideIcon; color: TileColor; title: string; action?: ReactNode; className?: string; children: ReactNode;
}) {
  return (
    <Card className={cn('min-w-0 overflow-hidden', className)}>
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-3.5">
        <IconTile icon={icon} color={color} size="sm" />
        <h2 className="min-w-0 flex-1 basis-40 truncate font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </Card>
  );
}
