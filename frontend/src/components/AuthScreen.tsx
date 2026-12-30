import { Scissors } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Card } from '@/components/ui/card';

/** The page around sign-in and signup: brand, title, and a card for the form. */
export function AuthScreen({ title, subtitle, className, children }: { title: string; subtitle?: string; className?: string; children: ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-linear-to-b from-accent to-background to-60% p-4 py-8">
      <div className={cn('w-full', className)}>
        <div className="mb-6 flex flex-col items-center text-center">
          <span aria-hidden="true" className="flex size-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-md"><Scissors className="size-7" /></span>
          <p className="mt-3 text-sm font-semibold text-accent-foreground" dir="ltr">FloSalon</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
        </div>
        <Card className="p-6 shadow-lg">{children}</Card>
      </div>
    </main>
  );
}
