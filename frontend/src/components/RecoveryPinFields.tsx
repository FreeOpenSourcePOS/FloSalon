'use client';

import { useTranslations } from 'use-intl';
import { RECOVERY_PIN_LENGTH, validateRecoveryPin } from '@shared/signup';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

/** Choosing a recovery PIN: what it is for, the PIN, and the PIN again. Lays out in a two-column grid. */
export function RecoveryPinFields({ pin, confirm, onPin, onConfirm }: {
  pin: string; confirm: string; onPin: (pin: string) => void; onConfirm: (pin: string) => void;
}) {
  const t = useTranslations('setup');
  const tp = useTranslations('recovery');
  const shared = { type: 'password', inputMode: 'numeric', autoComplete: 'off', dir: 'ltr', maxLength: RECOVERY_PIN_LENGTH, required: true } as const;
  const digits = (value: string) => value.replace(/\D/g, '');

  return (
    <>
      <p className="text-xs text-muted-foreground sm:col-span-2">{tp('purpose')}</p>
      <Field label={t('recoveryPin')} htmlFor="recovery_pin" hint={tp('pinRule', { count: RECOVERY_PIN_LENGTH })}>
        <Input id="recovery_pin" {...shared} value={pin} onChange={(e) => onPin(digits(e.target.value))}
          problem={pin && !validateRecoveryPin(pin) ? tp('pinRule', { count: RECOVERY_PIN_LENGTH }) : undefined} />
      </Field>
      <Field label={t('confirmRecoveryPin')} htmlFor="confirm_recovery_pin">
        <Input id="confirm_recovery_pin" {...shared} value={confirm} onChange={(e) => onConfirm(digits(e.target.value))}
          problem={confirm && confirm !== pin ? tp('pinMismatch') : undefined} />
      </Field>
    </>
  );
}
