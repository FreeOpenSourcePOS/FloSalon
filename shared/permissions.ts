/** Salon roles and the capabilities each one has. Shared by the API and the UI. */
export const ROLE_KEYS = ['owner', 'manager', 'cashier', 'stylist'] as const;
export type Role = (typeof ROLE_KEYS)[number];

const OWNER: readonly Role[] = ['owner'];
const OWNER_MANAGER: readonly Role[] = ['owner', 'manager'];
const COUNTER: readonly Role[] = ['owner', 'manager', 'cashier'];
const ALL_STAFF: readonly Role[] = ROLE_KEYS;

export const PERMISSIONS = {
  'orders.use': ALL_STAFF,
  'orders.item.cancel': OWNER_MANAGER,
  /** Seeing one's own appointments and marking them arrived or completed. */
  'appointments.use': ALL_STAFF,
  /** Everyone's appointments: booking, changing, cancelling and checking out. */
  'appointments.manage': COUNTER,
  /** Booking over leave, a closed salon, a full resource or a service the person does not do. */
  'appointments.override': OWNER_MANAGER,
  /** Opening hours, shifts, leave, blocked time and resources. */
  'schedule.manage': OWNER_MANAGER,
  'bills.manage': COUNTER,
  'customers.use': ALL_STAFF,
  'customers.delete': OWNER_MANAGER,
  /** Every ticket, bill and customer. Without it, only those one works on or created. */
  'records.view-all': COUNTER,
  'catalog.manage': OWNER_MANAGER,
  'reports.view': OWNER_MANAGER,
  'staff.manage': OWNER_MANAGER,
  /** Creating, changing or removing owner accounts. */
  'staff.privileged.manage': OWNER,
  'settings.manage': OWNER_MANAGER,
  'tax.manage': OWNER_MANAGER,
  'printers.manage': OWNER_MANAGER,
  'printers.print': ALL_STAFF,
  'cloud.manage': OWNER,
  'mobile-access.manage': OWNER_MANAGER,
  'support.use': ALL_STAFF,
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
