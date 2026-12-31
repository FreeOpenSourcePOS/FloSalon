import axios from 'axios';
import { useCallback } from 'react';
import { useTranslations } from 'use-intl';
import { usePrefsStore } from '@/store/prefs';

const KNOWN = {
  'Invalid credentials': 'invalidCredentials',
  'Email already in use': 'emailInUse',
  'Phone number already in use': 'phoneInUse',
  'Customer with this phone already exists': 'customerPhoneInUse',
  'Insufficient wallet balance': 'walletTooLow',
  'Bill is already paid': 'alreadyPaid',
  'The salon needs at least one active owner': 'needsOwner',
  'Payment is more than the outstanding balance': 'overBalance',
  'Enter an email address or a phone number to sign in with': 'emailOrPhone',
  'This staff member already has an appointment at this time': 'slotTaken',
  'This time is skipped when the clocks change': 'timeSkipped',
  'This appointment is already checked out': 'alreadyCheckedOut',
  'Wrong account or recovery PIN': 'wrongRecovery',
  'Current password is incorrect': 'wrongPassword',
  'This only works on the computer that runs FloSalon': 'thisComputerOnly',
  'This file is not a FloSalon backup': 'notBackup',
  'This backup was made by a newer version of FloSalon. Update the app first.': 'newerBackup',
  'This backup has no active owner': 'backupNoOwner',
  'The backup file is too large': 'backupTooLarge',
  'The backup could not be restored': 'restoreFailed',
  'Only the owner can back up or restore': 'backupNotAllowed',
  'The backup could not be saved': 'backupSaveFailed',
  'Choose another place: this is the database FloSalon is using': 'backupSameFile',
  'The current data could not be copied, so nothing was restored': 'backupCopyFailed',
  'The folder could not be opened': 'backupOpenFailed',
} as const;

/** Text for an English message from the app: its translation when known, else the given fallback with that message. */
export function useErrorText() {
  const t = useTranslations('errors');
  const english = usePrefsStore((state) => state.language === 'en');
  return useCallback(
    (message: string, fallback: string): string => {
      if (!message) return fallback;
      const known = KNOWN[message as keyof typeof KNOWN];
      if (known) return t(known);
      return english ? message : `${fallback} (${message})`;
    },
    [t, english],
  );
}

/** Text for a failed request: a translation when the API's English message is known, else the given fallback with that message. */
export function useApiError() {
  const t = useTranslations('errors');
  const errorText = useErrorText();
  return useCallback(
    (error: unknown, fallback: string): string => {
      if (!axios.isAxiosError(error)) return fallback;
      if (!error.response) return t('unreachable');
      if (error.response.status === 429) return t('tooMany');
      const data = error.response.data as { error?: string; message?: string } | undefined;
      return errorText(data?.error || data?.message || '', fallback);
    },
    [t, errorText],
  );
}
