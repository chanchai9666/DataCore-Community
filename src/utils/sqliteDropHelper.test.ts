import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isSqliteDatabaseFile, openDroppedSqliteFile } from './sqliteDropHelper';
import { useConnectionStore } from '../stores/connectionStore';
import { useTabStore } from '../stores/tabStore';
import { dbApi } from '../api/db';

vi.mock('../api/db', () => ({
  dbApi: {
    saveConnection: vi.fn().mockResolvedValue(undefined),
    openSession: vi.fn().mockResolvedValue(undefined),
    closeSession: vi.fn().mockResolvedValue(undefined),
    getConnections: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../stores/schemaStore', () => ({
  useSchemaStore: {
    getState: () => ({
      fetchSchemaTree: vi.fn().mockResolvedValue(undefined),
    }),
  },
}));

describe('sqliteDropHelper', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useConnectionStore.setState({
      connections: [],
      activeConnectionId: null,
      connectedConnectionIds: [],
    });
    useTabStore.setState({ tabs: [], activeTabId: null });
  });

  it('detects supported SQLite file extensions', () => {
    expect(isSqliteDatabaseFile('/tmp/app.db')).toBe(true);
    expect(isSqliteDatabaseFile('/tmp/DATA.SQLITE')).toBe(true);
    expect(isSqliteDatabaseFile('/tmp/legacy.sqlite3')).toBe(true);
    expect(isSqliteDatabaseFile('/tmp/archive.db3')).toBe(true);
    expect(isSqliteDatabaseFile('/tmp/data.csv')).toBe(false);
    expect(isSqliteDatabaseFile('/tmp/dump.sql')).toBe(false);
  });

  it('creates, connects, and opens a TableListTab for a newly dropped SQLite file', async () => {
    const res = await openDroppedSqliteFile('/Users/dev/chinook.sqlite');
    expect(res).not.toBeNull();
    expect(res?.isNew).toBe(true);
    expect(res?.connection.name).toBe('chinook');
    expect(res?.connection.driver).toBe('sqlite');
    expect(res?.connection.database).toBe('/Users/dev/chinook.sqlite');

    expect(dbApi.saveConnection).toHaveBeenCalledTimes(1);
    expect(dbApi.openSession).toHaveBeenCalledWith(
      res!.connection.id,
      `drop-init-${res!.connection.id}`
    );
    expect(dbApi.closeSession).toHaveBeenCalledWith(`drop-init-${res!.connection.id}`);
    expect(useConnectionStore.getState().connectedConnectionIds).toContain(res!.connection.id);
    expect(useConnectionStore.getState().activeConnectionId).toBe(res!.connection.id);
    expect(useTabStore.getState().tabs.some((t) => t.type === 'table-list')).toBe(true);
  });

  it('reuses existing SQLite connection if the same file path is dropped again', async () => {
    useConnectionStore.setState({
      connections: [
        {
          id: 'existing-sqlite-1',
          name: 'Existing DB',
          driver: 'sqlite',
          database: '/Users/dev/app.db',
        },
      ],
      activeConnectionId: null,
      connectedConnectionIds: [],
    });

    const res = await openDroppedSqliteFile('/Users/dev/app.db');
    expect(res?.isNew).toBe(false);
    expect(res?.connection.id).toBe('existing-sqlite-1');
    expect(dbApi.saveConnection).not.toHaveBeenCalled();
    expect(dbApi.closeSession).toHaveBeenCalledWith('drop-init-existing-sqlite-1');
    expect(useConnectionStore.getState().connectedConnectionIds).toContain('existing-sqlite-1');
  });

  it('still closes drop-init session in finally if post-open initialization throws (L-09c)', async () => {
    const connStore = useConnectionStore.getState();
    const markSpy = vi.spyOn(connStore, 'markConnected').mockImplementationOnce(() => {
      throw new Error('boom');
    });
    useConnectionStore.setState({
      connections: [
        {
          id: 'existing-sqlite-err',
          name: 'Broken DB',
          driver: 'sqlite',
          database: '/Users/dev/err.db',
        },
      ],
    });

    await expect(openDroppedSqliteFile('/Users/dev/err.db')).rejects.toThrow('boom');
    expect(dbApi.closeSession).toHaveBeenCalledWith('drop-init-existing-sqlite-err');
    markSpy.mockRestore();
  });
});
