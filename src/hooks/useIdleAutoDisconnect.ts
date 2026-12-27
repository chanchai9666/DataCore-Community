import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { listen } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import type { TFunction } from 'i18next';
import {
  clearSessionCache,
  getIdleDisconnectMinutes,
  touchSessionActivity,
} from '../api/db';
import { useConnectionStore } from '../stores/connectionStore';

export function useIdleAutoDisconnect(params: {
  connectedConnectionCount: number;
  t: TFunction;
}): {
  idleDisconnectMinutes: number;
  setIdleDisconnectMinutes: Dispatch<SetStateAction<number>>;
} {
  const { connectedConnectionCount, t } = params;
  const [idleDisconnectMinutes, setIdleDisconnectMinutes] = useState(0);

  // Load Global Idle Auto-Disconnect setting
  useEffect(() => {
    let cancelled = false;
    getIdleDisconnectMinutes()
      .then((mins) => {
        if (!cancelled) setIdleDisconnectMinutes(mins);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Throttle UI activity pings to backend SessionManager when Idle Auto-Disconnect is active
  useEffect(() => {
    if (idleDisconnectMinutes <= 0 || connectedConnectionCount === 0) {
      return;
    }
    let lastPingAt = 0;
    const pingActivity = () => {
      const now = Date.now();
      if (now - lastPingAt < 15_000) return;
      lastPingAt = now;
      void touchSessionActivity().catch(() => {});
    };
    const events: Array<keyof WindowEventMap> = [
      'mousemove',
      'mousedown',
      'keydown',
      'wheel',
      'touchstart',
    ];
    events.forEach((ev) => window.addEventListener(ev, pingActivity, { passive: true }));
    return () => {
      events.forEach((ev) => window.removeEventListener(ev, pingActivity));
    };
  }, [idleDisconnectMinutes, connectedConnectionCount]);

  // Listen for backend idle auto-disconnect events (keep open tabs intact, only mark disconnected)
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    listen<{ connectionId: string; connectionName?: string }>(
      'session://idle-disconnected',
      (event) => {
        const { connectionId, connectionName } = event.payload;
        clearSessionCache(undefined, connectionId);
        useConnectionStore.getState().markDisconnected(connectionId);
        const connState = useConnectionStore.getState();
        if (connState.activeConnectionId === connectionId) {
          connState.setActiveConnection(null);
        }
        toast.info(
          t('idleDisconnect.disconnectedToast', {
            name: connectionName || 'database',
            defaultValue: `Disconnected "${connectionName || 'database'}" due to inactivity`,
          })
        );
      }
    )
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [t]);

  return { idleDisconnectMinutes, setIdleDisconnectMinutes };
}
