import { create } from 'zustand';

interface BackupState {
  /** The backup picked for restoring and waiting for a confirmation. */
  chosen: string | null;
  restoring: boolean;
  /** Counts backups made, so that the Settings card reads the dates again. */
  made: number;
  /** Which of the two choices signup shows. */
  setupMode: 'new' | 'restore';
}

export const useBackupStore = create<BackupState>(() => ({ chosen: null, restoring: false, made: 0, setupMode: 'new' }));
