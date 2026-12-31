import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { WithNote } from '@/components/ui/field-check';
import { Label } from '@/components/ui/label';

/** Label, control and hint. What is wrong with the control shows in place of the hint. `htmlFor` must match the control's id. */
export function Field({ label, htmlFor, hint, className, children }: {
  label: string; htmlFor?: string; hint?: ReactNode; className?: string; children: ReactNode;
}) {
  return (
    <div className={cn('min-w-0', className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      <WithNote id={htmlFor} hint={hint}>{children}</WithNote>
    </div>
  );
}

export function Check({ id, label, checked, onChange, disabled }: {
  id: string; label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean;
}) {
  return (
    <div className="flex items-start gap-2">
      <input
        type="checkbox"
        id={id}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
      />
      <Label htmlFor={id} className="!mb-0">{label}</Label>
    </div>
  );
}
