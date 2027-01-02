import type { PermissionId } from '@shared/permissions';

/** Pages and the permission that opens each one; any of several when listed. Settings filters its own tabs. */
export const PAGE_PERMISSIONS: Record<string, PermissionId | readonly PermissionId[]> = {
  '/cash': 'cash.view',
  '/pay': ['pay.own', 'pay.view-all'],
  '/audit': 'audit.view',
  '/pos': 'orders.use',
  '/appointments': 'appointments.use',
  '/my-day': 'appointments.use',
  '/board': 'appointments.manage',
  '/reminders': 'appointments.manage',
  '/dashboard': 'reports.view',
  '/reports': 'reports.view',
  '/orders': 'orders.use',
  '/products': 'catalog.manage',
  '/stock': 'stock.view',
  '/customers': 'records.view-all',
  '/staff': 'staff.manage',
  '/customers/card': 'customers.use',
  '/prepaid': 'prepaid.view',
  '/settings': 'support.use',
};

/** A page not listed is open to everyone signed in. */
export function canOpen(path: string, permissions: readonly PermissionId[]): boolean {
  const needed = PAGE_PERMISSIONS[path];
  return !needed || [needed].flat().some((permission) => permissions.includes(permission));
}

/**
 * Where a role starts: after sign-in, and instead of a page it may not open. Settings (support) is for everyone.
 * On a phone, whoever only has their own appointments starts on their day.
 */
export function firstScreen(permissions: readonly PermissionId[], narrow = false): string {
  if (narrow && !permissions.includes('appointments.manage') && canOpen('/my-day', permissions)) return '/my-day';
  return ['/pos', '/appointments', '/dashboard'].find((path) => canOpen(path, permissions)) ?? '/settings';
}

/** The desktop export adds a trailing slash to every path. */
export const cleanPath = (pathname: string | null): string => (pathname || '/').replace(/(.)\/+$/, '$1');
