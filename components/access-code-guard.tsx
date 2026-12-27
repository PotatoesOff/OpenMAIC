'use client';

import { Fragment, createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { AccessCodeModal } from '@/components/access-code-modal';
import { modelSettingsClient } from '@/lib/model-settings/client';
import { reloadAgentRegistry } from '@/lib/orchestration/registry/store';

/**
 * Whether the app behind the guard is reachable: the status probe has answered
 * and no access code is still owed. Children render underneath the modal the
 * whole time, so anything that takes over the page on mount (the workbench's
 * first-run tour) must wait for this: a modal layer opened under the gate traps
 * focus away from the access-code input. Outside a guard there is no gate.
 */
const AccessCodeGateContext = createContext(true);

export function useAccessCodeGateOpen(): boolean {
  return useContext(AccessCodeGateContext);
}

export function AccessCodeGuard({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<{
    enabled: boolean;
    authenticated: boolean;
    loading: boolean;
  }>({ enabled: false, authenticated: false, loading: true });
  // The page mounted under the gate has already sent its requests (library,
  // folders, active runs, ...) and they were answered 401. Mounting it again
  // once the code is accepted lets every one of them be sent authorized.
  const [grantedCount, setGrantedCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/access-code/status')
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled) {
          setStatus({
            enabled: data.enabled,
            authenticated: data.authenticated,
            loading: false,
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          // Default to requiring auth on error — safer than silently disabling
          setStatus({ enabled: true, authenticated: false, loading: false });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const needsAuth = !status.loading && status.enabled && !status.authenticated;
  const gateOpen = !status.loading && !needsAuth;

  return (
    <AccessCodeGateContext.Provider value={gateOpen}>
      {needsAuth && (
        <AccessCodeModal
          open={true}
          onSuccess={() => {
            setStatus((s) => ({ ...s, authenticated: true }));
            setGrantedCount((n) => n + 1);
            // Model settings are read on mount, which on an ACCESS_CODE-gated
            // deployment is before any access cookie exists: the middleware
            // answers 401 and nothing is known about the workspace's models
            // until a reload. Read them again now that the request will be
            // authorized.
            void modelSettingsClient.load();
            // The same for the custom agents.
            void reloadAgentRegistry();
          }}
        />
      )}
      <Fragment key={grantedCount}>{children}</Fragment>
    </AccessCodeGateContext.Provider>
  );
}
