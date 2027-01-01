import { create } from 'zustand';
import type { PermissionId } from '@shared/permissions';
import type { StartingData } from '@shared/signup';
import api from '@/lib/api';
import type { User, Tenant } from '@/lib/types';
import { usePrefsStore } from '@/store/prefs';

export interface SetupData {
  name: string;
  email: string;
  phone: string;
  password: string;
  business_name: string;
  country: string;
  currency: string;
  timezone: string;
  language: string;
  recovery_pin: string;
  terms_accepted: boolean;
  starting_data: StartingData;
}

interface AuthState {
  user: User | null;
  tenant: Tenant | null;
  loading: boolean;
  needsSetup: boolean;

  login: (identifier: string, password: string) => Promise<void>;
  setup: (data: SetupData) => Promise<void>;
  logout: () => void;
  loadFromStorage: () => Promise<void>;
  /** Reads the store's name, region and look again after settings change. */
  refreshTenant: () => Promise<void>;
}

const applyTenantPrefs = (tenant: Tenant) =>
  usePrefsStore.getState().apply({ language: tenant.language, accent: tenant.theme_accent, mode: tenant.theme_mode }).catch(() => {});

export const useAuthStore = create<AuthState>((set) => {
  async function startSession(data: { access_token: string; user: User; tenants: Tenant[] }) {
    localStorage.setItem('token', data.access_token);
    await applyTenantPrefs(data.tenants[0]);
    set({ user: data.user, tenant: data.tenants[0], needsSetup: false });
  }

  return {
    user: null,
    tenant: null,
    loading: true,
    needsSetup: false,

    login: async (identifier, password) => {
      const { data } = await api.post('/auth/login', { identifier, password });
      await startSession(data);
    },

    setup: async (payload) => {
      const { data } = await api.post('/auth/setup/initialize', payload);
      await startSession(data);
    },

    logout: () => {
      // Sent with the request: the token is gone from storage before the interceptor looks for it.
      const headers = { Authorization: `Bearer ${localStorage.getItem('token')}` };
      api.post('/auth/logout', undefined, { headers }).catch(() => {});
      localStorage.removeItem('token');
      set({ user: null, tenant: null });
    },

    loadFromStorage: async () => {
      try {
        const { data: setupStatus } = await api.get('/auth/setup/status');
        if (setupStatus.needsSetup) {
          set({ loading: false, needsSetup: true });
          return;
        }
      } catch {
        // backend not reachable yet — fall through to normal auth check
      }

      if (!localStorage.getItem('token')) {
        set({ loading: false });
        return;
      }

      try {
        const { data } = await api.get('/auth/me');
        await applyTenantPrefs(data.tenants[0]);
        set({ user: data.user, tenant: data.tenants[0], loading: false });
      } catch {
        localStorage.removeItem('token');
        set({ loading: false });
      }
    },

    refreshTenant: async () => {
      const { data } = await api.get('/auth/me');
      await applyTenantPrefs(data.tenants[0]);
      set({ user: data.user, tenant: data.tenants[0] });
    },
  };
});

/** True when the signed-in user's role allows the action. The API checks again. */
export function useCan(permission: PermissionId): boolean {
  return useAuthStore((state) => state.user?.permissions?.includes(permission) ?? false);
}
