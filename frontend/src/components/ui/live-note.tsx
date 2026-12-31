import { WifiOff } from 'lucide-react';
import { useTranslations } from 'use-intl';

/** Says quietly that the screen is no longer updating at once. */
export function LiveNote({ live }: { live: boolean }) {
  const t = useTranslations('common');
  return (
    <p role="status" className="flex items-center gap-1.5 text-sm text-muted-foreground empty:sr-only">
      {!live && <><WifiOff aria-hidden="true" className="size-4" /> {t('notLive')}</>}
    </p>
  );
}
