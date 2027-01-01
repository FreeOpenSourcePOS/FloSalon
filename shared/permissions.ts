/** Salon roles and the capabilities each one has. Shared by the API and the UI. */
export const ROLE_KEYS = ['owner', 'manager', 'cashier', 'stylist', 'assistant', 'accountant'] as const;
export type Role = (typeof ROLE_KEYS)[number];

const OWNER: readonly Role[] = ['owner'];
const OWNER_MANAGER: readonly Role[] = ['owner', 'manager'];
const COUNTER: readonly Role[] = ['owner', 'manager', 'cashier'];
// Listed by name: a new role gets nothing until it is added here.
const SERVICE: readonly Role[] = ['owner', 'manager', 'cashier', 'stylist'];
const SALON: readonly Role[] = [...SERVICE, 'assistant'];
const EVERYONE: readonly Role[] = [...SALON, 'accountant'];

export const PERMISSIONS = {
  'orders.use': SERVICE,
  'orders.item.cancel': OWNER_MANAGER,
  /** Seeing one's own appointments and marking them arrived or completed. */
  'appointments.use': SALON,
  /** Everyone's appointments: booking, changing, cancelling and checking out. */
  'appointments.manage': COUNTER,
  /** Booking over leave, a closed salon, a full resource or a service the person does not do. */
  'appointments.override': OWNER_MANAGER,
  /** Opening hours, shifts, leave, blocked time and resources. */
  'schedule.manage': OWNER_MANAGER,
  'bills.manage': COUNTER,
  /** Fixing the method of a payment, and changing a client's points by hand. */
  'payments.correct': OWNER_MANAGER,
  'refunds.view': [...COUNTER, 'accountant'],
  /** Without it, a manager's PIN. */
  'refunds.create': OWNER_MANAGER,
  /** Money back another way than it was paid. */
  'refunds.other-method': OWNER,
  /** Opening and closing the day, cash entries and expenses. */
  'cash.day': COUNTER,
  'cash.view': [...COUNTER, 'accountant'],
  'cash.reopen': OWNER_MANAGER,
  'tips.payout': COUNTER,
  'pay.own': SALON,
  'pay.view-all': [...OWNER_MANAGER, 'accountant'],
  /** Commission rules, payouts and adjustments. */
  'pay.manage': OWNER,
  'audit.view': OWNER,
  'customers.use': SALON,
  'customers.delete': OWNER_MANAGER,
  /** Allergies, health notes and patch tests. Stylists and assistants only for their own clients. */
  'health.view': SALON,
  'health.edit': SERVICE,
  /** Starting a service after a reaction to its patch test. */
  'health.override': OWNER_MANAGER,
  'clients.merge': OWNER_MANAGER,
  /** Packages, memberships and vouchers, and their entries. */
  'prepaid.view': [...COUNTER, 'accountant'],
  'prepaid.use': COUNTER,
  'prepaid.adjust': OWNER_MANAGER,
  'prepaid.cancel': OWNER,
  /** Tax timing, commission on covered work, voucher terms and renewal reminders. */
  'prepaid.settings': OWNER,
  /** Every ticket, bill and customer. Without it, only those one works on or created. */
  'records.view-all': COUNTER,
  'catalog.manage': OWNER_MANAGER,
  'reports.view': [...OWNER_MANAGER, 'accountant'],
  'stock.view': [...OWNER_MANAGER, 'accountant'],
  /** Purchases, counts, suppliers and changing stock by hand. */
  'stock.manage': OWNER_MANAGER,
  'staff.manage': OWNER_MANAGER,
  /** Creating, changing or removing owner accounts. */
  'staff.privileged.manage': OWNER,
  'settings.manage': OWNER_MANAGER,
  'tax.manage': OWNER_MANAGER,
  'printers.manage': OWNER_MANAGER,
  'printers.print': EVERYONE,
  'cloud.manage': OWNER,
  'mobile-access.manage': OWNER_MANAGER,
  'support.use': EVERYONE,
  'database.manage': OWNER,
  /** Letting other devices on the network reach FloSalon. */
  'network.manage': OWNER,
} as const satisfies Record<string, readonly Role[]>;

export type PermissionId = keyof typeof PERMISSIONS;

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLE_KEYS as readonly string[]).includes(value);
}

export function roleHasPermission(role: unknown, permission: PermissionId): boolean {
  return isRole(role) && (PERMISSIONS[permission] as readonly Role[]).includes(role);
}
