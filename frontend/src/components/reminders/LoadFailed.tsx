import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/ui/notice';

export function LoadFailed({ onRetry }: { onRetry: () => void }) {
  const tc = useTranslations('common');
  const ts = useTranslations('schedule');
  return (
    <Notice role="status">
      <span className="min-w-0 flex-1">{tc('loadFailed')}</span>
      <Button size="sm" variant="outline" onClick={onRetry}>{ts('retry')}</Button>
    </Notice>
  );
}
