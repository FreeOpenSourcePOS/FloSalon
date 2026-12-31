/** Rules of first-time signup and password recovery, shared by the API and the UI. */

export const STARTING_DATA = ['starter', 'demo', 'empty'] as const;
export type StartingData = (typeof STARTING_DATA)[number];

export const RECOVERY_PIN_LENGTH = 6;

/** Six digits, but not one digit repeated or a straight run such as 123456 or 654321. */
export function validateRecoveryPin(pin: unknown): boolean {
  if (typeof pin !== 'string' || !new RegExp(`^\\d{${RECOVERY_PIN_LENGTH}}$`).test(pin)) return false;
  const steps = new Set([...pin].slice(1).map((digit, index) => Number(digit) - Number(pin[index])));
  return !(steps.size === 1 && [-1, 0, 1].includes([...steps][0]));
}

export const RECOVERY_PIN_MESSAGE = `The recovery PIN must be ${RECOVERY_PIN_LENGTH} digits, not all the same or in a row`;

/** Raise it when the published terms change, so that later signups record the new one. */
export const TERMS_VERSION = '2026-12-31';
export const TERMS_LINKS = {
  terms: 'https://flopos.com/terms',
  privacy: 'https://flopos.com/privacy',
  disclaimer: 'https://flopos.com/disclaimer',
} as const;
