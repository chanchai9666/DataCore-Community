// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { useIdleAutoDisconnect } from './useIdleAutoDisconnect';
import * as dbApi from '../api/db';
import { useConnectionStore } from '../stores/connectionStore';

let idleDisconnectedHandler:
  | ((event: { payload: { connectionId: string; connectionName?: string } }) => void)
  | null = null;

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (eventName: string, handler: (event: { payload: any }) => void) => {
    if (eventName === 'session://idle-disconnected') {
      idleDisconnectedHandler = handler;
    }
    return () => {
      if (eventName === 'session://idle-disconnected') {
        idleDisconnectedHandler = null;
      }
    };
  }),
}));

vi.mock('sonner', () => ({
  toast: {
    info: vi.fn(),
  },
}));

vi.mock('../api/db', () => ({
  clearSessionCache: vi.fn(),
  getIdleDisconnectMinutes: vi.fn().mockResolvedValue(15),
  touchSessionActivity: vi.fn().mockResolvedValue(undefined),
}));

describe('useIdleAutoDisconnect', () => {
  const t = ((_key: string, opts?: { defaultValue?: string }) =>
    opts?.defaultValue || '') as any;

  beforeEach(() => {
    vi.clearAllMocks();
    idleDisconnectedHandler = null;
    useConnectionStore.setState({
      connections: [{ id: 'c1', name: 'Prod', driver: 'postgres', database: 'prod' }],
      activeConnectionId: 'c1',
      connectedConnectionIds: ['c1'],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads idleDisconnectMinutes on mount', async () => {
    const { result } = renderHook(() =>
      useIdleAutoDisconnect({
        connectedConnectionCount: 1,
        t,
      })
    );

    await waitFor(() => {
      expect(result.current.idleDisconnectMinutes).toBe(15);
    });
  });

  it('clears session cache and marks connection disconnected on session://idle-disconnected', async () => {
    renderHook(() =>
      useIdleAutoDisconnect({
        connectedConnectionCount: 1,
        t,
      })
    );

    await waitFor(() => {
      expect(idleDisconnectedHandler).not.toBeNull();
    });

    act(() => {
      idleDisconnectedHandler!({
        payload: { connectionId: 'c1', connectionName: 'Prod' },
      });
    });

    expect(dbApi.clearSessionCache).toHaveBeenCalledWith(undefined, 'c1');
    expect(useConnectionStore.getState().connectedConnectionIds).not.toContain('c1');
    expect(useConnectionStore.getState().activeConnectionId).toBeNull();
  });
});
