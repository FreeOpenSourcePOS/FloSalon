import { ButtonHTMLAttributes, forwardRef } from 'react';
import { cn } from '@/lib/utils';

type Variant = 'default' | 'secondary' | 'outline' | 'ghost' | 'destructive';
type Size = 'default' | 'sm' | 'lg' | 'xl' | 'icon' | 'icon-sm';

const variantClasses: Record<Variant, string> = {
  default: 'bg-primary text-primary-foreground shadow-xs hover:bg-primary-hover',
  secondary: 'bg-secondary text-secondary-foreground hover:bg-border',
  outline: 'border border-border bg-card shadow-xs hover:bg-secondary',
  ghost: 'hover:bg-secondary',
  destructive: 'bg-destructive-solid text-white shadow-xs hover:opacity-90',
};

const sizeClasses: Record<Size, string> = {
  default: 'h-9 px-4 text-sm',
  sm: 'h-8 px-3 text-sm',
  lg: 'h-10 px-6 text-base',
  /** For the main action of a touch screen. */
  xl: 'h-12 rounded-xl px-6 text-base font-semibold',
  icon: 'h-9 w-9',
  'icon-sm': 'h-8 w-8',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'default', size = 'default', ...props }, ref) => (
    <button
      ref={ref}
      className={cn(
        'inline-flex shrink-0 items-center justify-center gap-2 rounded-lg font-medium outline-none transition-all active:scale-[0.98]',
        'focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 [&_svg]:shrink-0',
        variantClasses[variant],
        sizeClasses[size],
        className
      )}
      {...props}
    />
  )
);
Button.displayName = 'Button';
