import type { PermissionId } from '@shared/permissions';

/** Pages and the permission that opens each one. Settings filters its own tabs. */
export const PAGE_PERMISSIONS: Record<string, PermissionId> = {
  '/pos': 'orders.use',
  '/appointments': 'appointments.use',
  '/board': 'appointments.manage',
  '/dashboard': 'reports.view',
  '/orders': 'orders.use',
  '/products': 'catalog.manage',
  '/customers': 'records.view-all',
  '/staff': 'staff.manage',
  '/settings': 'support.use',
};

/** The desktop export adds a trailing slash to every path. */
export const cleanPath = (pathname: string | null): string => (pathname || '/').replace(/(.)\/+$/, '$1');
