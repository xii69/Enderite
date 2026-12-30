'use client';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiRequestError, setCsrf, setUnauthorizedHandler } from '@/lib/api';
import { useAppearance, type AccountAppearance } from '@/components/appearance-provider';

import type { Permission } from '@enderite/shared';
import { hasPermission, hasPermissionOn } from '@/lib/permissions';
export interface Me { id: string; username: string; totpEnabled: boolean; mfaVerified: boolean; isOwner: boolean; permissions: Permission[]; serverPermissions?: Record<string, Permission[]>; allServers: boolean; allDatabases: boolean; preferences?: AccountAppearance }
interface AuthCtx { me: Me | null; refresh: () => Promise<void>; logout: () => Promise<void>; can: (...p: Permission[]) => boolean; /** may this be done on that server */ canOn: (serverId: string, ...p: Permission[]) => boolean }
const Ctx = createContext<AuthCtx>({ me: null, refresh: async () => {}, logout: async () => {}, can: () => false, canOn: () => false });
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { adopt, t } = useAppearance();
  const [me, setMe] = useState<Me | null>(null);
  const [fatal, setFatal] = useState('');

  const refresh = useCallback(async () => {
    try {
      const r = await api<Me & { csrfToken?: string }>('GET', '/auth/me');
      if (!r.mfaVerified) { router.replace('/login'); return; }
      setCsrf(r.csrfToken);
      if (r.preferences) adopt(r.preferences);
      setMe(r);
    } catch (e) {
      if (e instanceof ApiRequestError && e.status === 401) router.replace('/login');
      else setFatal(`Cannot reach the Enderite API: ${(e as Error).message}`);
    }
  }, [router, adopt]);

  useEffect(() => { void refresh(); }, [refresh]);
  // Any request answered with 401 means the session ended (expired, signed out elsewhere, account disabled): go and sign in
  // instead of leaving a page full of "Session expired" errors.
  useEffect(() => {
    let gone = false;
    setUnauthorizedHandler(() => { if (gone) return; gone = true; setCsrf(undefined); router.replace('/login?expired=1'); });
    return () => setUnauthorizedHandler(undefined);
  }, [router]);

  const logout = useCallback(async () => {
    // Take the pages down first: their background refreshes must not run against a session that is being ended
    // (they would be refused, and the panel would then claim the session "expired").
    setUnauthorizedHandler(undefined);
    setMe(null); adopt(null);
    await api('POST', '/auth/logout').catch(() => undefined);
    setCsrf(undefined); window.location.assign('/login');
  }, [router, adopt]);

  if (fatal) return <div role="alert" className="grid min-h-screen place-items-center px-4 text-center text-danger">{fatal}</div>;
  if (!me) return <div className="grid min-h-screen place-items-center text-sm text-muted" aria-busy>{t('common.loading')}</div>;
  return <Ctx.Provider value={{ me, refresh, logout, can: (...p) => hasPermission(me, p), canOn: (id, ...p) => hasPermissionOn(me, id, p) }}>{children}</Ctx.Provider>;
}
