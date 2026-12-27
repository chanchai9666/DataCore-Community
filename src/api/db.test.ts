import { describe, it, expect, vi, beforeEach } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import {
  openSession,
  closeSession,
  disconnectConnection,
  clearSessionCache,
  executeDirectQuery,
  getConnections,
} from './db';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

describe('dbApi session management & deduplication', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearSessionCache();
  });

  it('calls invoke("open_session") when openSession is called', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);

    await openSession('conn-1', 'tab-1');

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('open_session', {
      connectionId: 'conn-1',
      tabId: 'tab-1',
    });
  });

  it('deduplicates concurrent in-flight calls to openSession for the same connection and tab', async () => {
    let resolveInvoke: () => void = () => {};
    const pendingPromise = new Promise<void>((resolve) => {
      resolveInvoke = resolve;
    });

    vi.mocked(invoke).mockReturnValueOnce(pendingPromise);

    const call1 = openSession('conn-1', 'tab-1');
    const call2 = openSession('conn-1', 'tab-1');

    // Both should be awaiting the same promise; invoke should only be called once
    expect(invoke).toHaveBeenCalledTimes(1);

    resolveInvoke();
    await Promise.all([call1, call2]);

    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('returns immediately without calling invoke if session is already established', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);

    await openSession('conn-1', 'tab-1');
    expect(invoke).toHaveBeenCalledTimes(1);

    // Second call after resolution should not call invoke again
    await openSession('conn-1', 'tab-1');
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('clears in-flight promise on error so subsequent call can retry', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error('Connection failed'));

    await expect(openSession('conn-1', 'tab-1')).rejects.toThrow('Connection failed');
    expect(invoke).toHaveBeenCalledTimes(1);

    // Next attempt should call invoke again
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await expect(openSession('conn-1', 'tab-1')).resolves.toBeUndefined();
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('invalidates established session when closeSession is called', async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);

    await openSession('conn-1', 'tab-1');
    expect(invoke).toHaveBeenCalledTimes(1);

    await closeSession('tab-1');
    expect(invoke).toHaveBeenCalledWith('close_session', { tabId: 'tab-1' });

    // Next openSession for tab-1 should invoke again
    await openSession('conn-1', 'tab-1');
    expect(invoke).toHaveBeenCalledTimes(3); // open_session, close_session, open_session
  });

  it('invalidates all established sessions for a connection when disconnectConnection is called', async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);

    await openSession('conn-1', 'tab-1');
    await openSession('conn-1', 'tab-2');
    expect(invoke).toHaveBeenCalledTimes(2);

    await disconnectConnection('conn-1');
    expect(invoke).toHaveBeenCalledWith('disconnect_connection', { connectionId: 'conn-1' });

    // Both tab-1 and tab-2 should invoke again
    await openSession('conn-1', 'tab-1');
    await openSession('conn-1', 'tab-2');
    expect(invoke).toHaveBeenCalledTimes(5);
  });

  it('does not poison session cache if closeSession runs while openSession is in flight (#293)', async () => {
    let resolveOpen!: () => void;
    const openPending = new Promise<void>((resolve) => {
      resolveOpen = resolve;
    });

    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === 'open_session') {
        return openPending;
      }
      return undefined;
    });

    const pOpen = openSession('conn-1', 'tab-race');
    await closeSession('tab-race');
    resolveOpen();
    await pOpen;

    // A subsequent openSession MUST invoke open_session again rather than thinking it is established
    vi.mocked(invoke).mockResolvedValue(undefined);
    await openSession('conn-1', 'tab-race');

    const openCalls = vi
      .mocked(invoke)
      .mock.calls.filter(([cmd]) => cmd === 'open_session');
    expect(openCalls).toHaveLength(2);
    // The orphaned in-flight open should also trigger cleanup close_session
    const closeCalls = vi
      .mocked(invoke)
      .mock.calls.filter(([cmd, args]) => cmd === 'close_session' && (args as any)?.tabId === 'tab-race');
    expect(closeCalls.length).toBeGreaterThanOrEqual(2);
  });

  it('does not fire compensating close_session when a replacement session for the same tabId is in flight or established (#297)', async () => {
    // Case 1: tab-1 opens conn-1 (slow), closes, then opens conn-2 (already established) before conn-1 settles
    let resolveStale1!: () => void;
    let openCallIndex = 0;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === 'open_session') {
        openCallIndex++;
        if (openCallIndex === 1) {
          return new Promise<void>((resolve) => {
            resolveStale1 = resolve;
          });
        }
      }
      return undefined;
    });

    const pStale1 = openSession('conn-1', 'tab-reused');
    await closeSession('tab-reused');
    // Replacement on a DIFFERENT connection finishes and enters establishedSessions
    await openSession('conn-2', 'tab-reused');

    const closeCallsBefore = vi
      .mocked(invoke)
      .mock.calls.filter(([cmd, args]) => cmd === 'close_session' && (args as any)?.tabId === 'tab-reused').length;

    resolveStale1();
    await pStale1;

    const closeCallsAfter = vi
      .mocked(invoke)
      .mock.calls.filter(([cmd, args]) => cmd === 'close_session' && (args as any)?.tabId === 'tab-reused').length;
    expect(closeCallsAfter).toBe(closeCallsBefore);

    // Case 2: tab-2 opens conn-1 (slow), closes, then re-opens conn-1 (already established) before stale resolves
    let resolveStale2!: () => void;
    let openCallIndex2 = 0;
    vi.mocked(invoke).mockClear();
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === 'open_session') {
        openCallIndex2++;
        if (openCallIndex2 === 1) {
          return new Promise<void>((resolve) => {
            resolveStale2 = resolve;
          });
        }
      }
      return undefined;
    });

    const pStale2 = openSession('conn-1', 'tab-same-conn');
    await closeSession('tab-same-conn');
    await openSession('conn-1', 'tab-same-conn');

    const closeCallsBefore2 = vi
      .mocked(invoke)
      .mock.calls.filter(([cmd, args]) => cmd === 'close_session' && (args as any)?.tabId === 'tab-same-conn').length;

    resolveStale2();
    await pStale2;

    const closeCallsAfter2 = vi
      .mocked(invoke)
      .mock.calls.filter(([cmd, args]) => cmd === 'close_session' && (args as any)?.tabId === 'tab-same-conn').length;
    expect(closeCallsAfter2).toBe(closeCallsBefore2);
  });

  it('evicts prior database session when same tabId switches database (FE-003)', async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);

    await openSession('conn-1', 'tab-db-switch', 'db_a');
    expect(invoke).toHaveBeenCalledTimes(1);

    // Same tab + same db -> cache hit
    await openSession('conn-1', 'tab-db-switch', 'db_a');
    expect(invoke).toHaveBeenCalledTimes(1);

    // Switch to db_b on same tab -> must open_session and evict db_a
    await openSession('conn-1', 'tab-db-switch', 'db_b');
    expect(invoke).toHaveBeenCalledTimes(2);

    // Switch back to db_a -> must invoke open_session again because db_b evicted db_a
    await openSession('conn-1', 'tab-db-switch', 'db_a');
    expect(invoke).toHaveBeenCalledTimes(3);

    // clearSessionCache(tabId) deletes the entry cleanly
    clearSessionCache('tab-db-switch');
    await openSession('conn-1', 'tab-db-switch', 'db_a');
    expect(invoke).toHaveBeenCalledTimes(4);
  });

  it('passes explicit driver to splitSqlStatements in executeDirectQuery so MSSQL trailing-backslash literals split cleanly (L-09a)', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === 'execute_query') {
        return { columns: [], rows: [], execution_time_ms: 1 };
      }
      return undefined;
    });

    const sql =
      "CREATE LOGIN [alice] WITH PASSWORD = N'Pass\\';\nCREATE USER [alice] FOR LOGIN [alice];";
    await executeDirectQuery('conn-mssql', sql, undefined, 'mssql');

    const executedSqls = vi
      .mocked(invoke)
      .mock.calls.filter(([cmd]) => cmd === 'execute_query')
      .map(([, args]) => (args as { sql: string }).sql);

    expect(executedSqls).toEqual([
      "CREATE LOGIN [alice] WITH PASSWORD = N'Pass\\';",
      'CREATE USER [alice] FOR LOGIN [alice];',
    ]);
  });

  it('uses cached connection driver in executeDirectQuery when driver argument is omitted (L-09a)', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === 'get_connections') {
        return [
          {
            id: 'conn-pg-cached',
            name: 'PG',
            driver: 'postgres',
            database: 'app',
          },
        ];
      }
      if (cmd === 'execute_query') {
        return { columns: [], rows: [], execution_time_ms: 1 };
      }
      return undefined;
    });

    await getConnections();
    const sql =
      "CREATE ROLE alice LOGIN PASSWORD 'Pass\\';\nGRANT USAGE ON SCHEMA public TO alice;";
    await executeDirectQuery('conn-pg-cached', sql);

    const executedSqls = vi
      .mocked(invoke)
      .mock.calls.filter(([cmd]) => cmd === 'execute_query')
      .map(([, args]) => (args as { sql: string }).sql);

    expect(executedSqls).toEqual([
      "CREATE ROLE alice LOGIN PASSWORD 'Pass\\';",
      'GRANT USAGE ON SCHEMA public TO alice;',
    ]);
  });

  it('forwards confirmProduction in executeQuery only when provided', async () => {
    vi.mocked(invoke).mockResolvedValue({ columns: [], rows: [], execution_time_ms: 1 });
    const { executeQuery } = await import('./db');

    await executeQuery('tab-1', 'SELECT 1;');
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith('execute_query', {
      tabId: 'tab-1',
      sql: 'SELECT 1;',
    });

    await executeQuery('tab-1', 'DROP TABLE users;', undefined, 'CONFIRM');
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith('execute_query', {
      tabId: 'tab-1',
      sql: 'DROP TABLE users;',
      confirmProduction: 'CONFIRM',
    });
  });
});
