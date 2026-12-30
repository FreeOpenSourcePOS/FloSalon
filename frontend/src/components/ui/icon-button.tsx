import type { LucideIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';

/** An icon that says what it does on hover, on focus and to screen readers. */
export function IconButton({ icon: Icon, label, name, destructive, variant = 'ghost', size = 'icon-sm', className, ...props }: Omit<ComponentProps<typeof Button>, 'children' | 'name'> & {
  icon: LucideIcon;
  label: string;
  /** What it acts on, for screen readers in a list of the same buttons. */
  name?: string;
  destructive?: boolean;
}) {
  return (
    <Tooltip text={label}>
      <Button
        type="button"
        variant={variant}
        size={size}
        aria-label={name ? `${label}: ${name}` : label}
        className={cn(variant === 'ghost' && 'text-muted-foreground hover:text-foreground', destructive && 'hover:text-destructive', className)}
        {...props}
      >
        <Icon aria-hidden="true" className="size-4" />
      </Button>
    </Tooltip>
  );
}
