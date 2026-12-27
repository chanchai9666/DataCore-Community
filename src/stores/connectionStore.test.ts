import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useConnectionStore } from './connectionStore';
import { dbApi } from '../api/db';
import type { ConnectionConfig } from '../types/db';

vi.mock('../api/db', () => ({
  dbApi: {
    getConnections: vi.fn(),
    saveConnection: vi.fn(),
    deleteConnection: vi.fn(),
  },
}));

describe('connectionStore', () => {
  const mockConfig: ConnectionConfig = {
    id: 'conn-1',
    name: 'Local SQLite',
    driver: 'sqlite',
    database: '/path/to/test.db',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useConnectionStore.setState({
      connections: [],
      activeConnectionId: null,
      loading: false,
      error: null,
    });
  });

  it('should load connections from dbApi', async () => {
    vi.mocked(dbApi.getConnections).mockResolvedValueOnce([mockConfig]);

    await useConnectionStore.getState().loadConnections();

    const state = useConnectionStore.getState();
    expect(state.connections).toEqual([mockConfig]);
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
  });

  it('should handle errors when loading connections', async () => {
    vi.mocked(dbApi.getConnections).mockRejectedValueOnce(new Error('Failed to load'));

    await useConnectionStore.getState().loadConnections();

    const state = useConnectionStore.getState();
    expect(state.connections).toEqual([]);
    expect(state.loading).toBe(false);
    expect(state.error).toBe('Failed to load');
  });

  it('should set active connection', () => {
    useConnectionStore.getState().setActiveConnection('conn-1');
    expect(useConnectionStore.getState().activeConnectionId).toBe('conn-1');

    useConnectionStore.getState().setActiveConnection(null);
    expect(useConnectionStore.getState().activeConnectionId).toBeNull();
  });

  it('should add connection and update state', async () => {
    vi.mocked(dbApi.saveConnection).mockResolvedValueOnce(undefined);

    await useConnectionStore.getState().addConnection(mockConfig, 'secret');

    expect(dbApi.saveConnection).toHaveBeenCalledWith(mockConfig, 'secret');
    expect(useConnectionStore.getState().connections).toEqual([mockConfig]);
  });

  it('should update existing connection in state when added with same id', async () => {
    useConnectionStore.setState({ connections: [mockConfig] });
    vi.mocked(dbApi.saveConnection).mockResolvedValueOnce(undefined);

    const updatedConfig: ConnectionConfig = {
      ...mockConfig,
      name: 'Updated SQLite',
    };

    await useConnectionStore.getState().addConnection(updatedConfig);

    const state = useConnectionStore.getState();
    expect(state.connections).toHaveLength(1);
    expect(state.connections[0].name).toBe('Updated SQLite');
  });

  it('should remove connection and reset activeConnectionId if active', async () => {
    useConnectionStore.setState({
      connections: [mockConfig],
      activeConnectionId: 'conn-1',
    });
    vi.mocked(dbApi.deleteConnection).mockResolvedValueOnce(undefined);

    await useConnectionStore.getState().removeConnection('conn-1');

    expect(dbApi.deleteConnection).toHaveBeenCalledWith('conn-1');
    const state = useConnectionStore.getState();
    expect(state.connections).toHaveLength(0);
    expect(state.activeConnectionId).toBeNull();
  });

  it('should mark connection as connected and disconnected', () => {
    const store = useConnectionStore.getState();
    expect(store.connectedConnectionIds).toEqual([]);

    store.markConnected('conn-1');
    expect(useConnectionStore.getState().connectedConnectionIds).toEqual(['conn-1']);

    // Duplicate connect call does not duplicate id
    store.markConnected('conn-1');
    expect(useConnectionStore.getState().connectedConnectionIds).toEqual(['conn-1']);

    store.markConnected('conn-2');
    expect(useConnectionStore.getState().connectedConnectionIds).toEqual(['conn-1', 'conn-2']);

    store.markDisconnected('conn-1');
    expect(useConnectionStore.getState().connectedConnectionIds).toEqual(['conn-2']);
  });

  it('should clean up connectedConnectionIds when connection is removed', async () => {
    useConnectionStore.setState({
      connections: [mockConfig],
      connectedConnectionIds: ['conn-1'],
    });
    vi.mocked(dbApi.deleteConnection).mockResolvedValueOnce(undefined);

    await useConnectionStore.getState().removeConnection('conn-1');

    expect(useConnectionStore.getState().connectedConnectionIds).toEqual([]);
  });

  it('should move connection to a folder and save', async () => {
    useConnectionStore.setState({
      connections: [mockConfig],
    });
    vi.mocked(dbApi.saveConnection).mockResolvedValueOnce(undefined);

    await useConnectionStore.getState().moveConnectionToFolder('conn-1', 'Production');

    expect(dbApi.saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'conn-1', folder: 'Production' })
    );
    expect(useConnectionStore.getState().connections[0].folder).toBe('Production');

    // Move to root (undefined)
    await useConnectionStore.getState().moveConnectionToFolder('conn-1', '');
    expect(useConnectionStore.getState().connections[0].folder).toBeUndefined();
  });

  it('should rename folder across all affected connections', async () => {
    const conn1 = { ...mockConfig, id: 'c1', folder: 'OldFolder' };
    const conn2 = { ...mockConfig, id: 'c2', folder: 'OldFolder' };
    const conn3 = { ...mockConfig, id: 'c3', folder: 'Other' };
    useConnectionStore.setState({
      connections: [conn1, conn2, conn3],
    });
    vi.mocked(dbApi.saveConnection).mockResolvedValue(undefined);

    await useConnectionStore.getState().renameFolderInConnections('OldFolder', 'NewFolder');

    const conns = useConnectionStore.getState().connections;
    expect(conns.find((c) => c.id === 'c1')?.folder).toBe('NewFolder');
    expect(conns.find((c) => c.id === 'c2')?.folder).toBe('NewFolder');
    expect(conns.find((c) => c.id === 'c3')?.folder).toBe('Other');
  });

  it('should remove folder from all affected connections', async () => {
    const conn1 = { ...mockConfig, id: 'c1', folder: 'ToDrop' };
    const conn2 = { ...mockConfig, id: 'c2', folder: 'ToKeep' };
    useConnectionStore.setState({
      connections: [conn1, conn2],
    });
    vi.mocked(dbApi.saveConnection).mockResolvedValue(undefined);

    await useConnectionStore.getState().removeFolderFromConnections('ToDrop');

    const conns = useConnectionStore.getState().connections;
    expect(conns.find((c) => c.id === 'c1')?.folder).toBeUndefined();
    expect(conns.find((c) => c.id === 'c2')?.folder).toBe('ToKeep');
  });

  it('ignores stale loadConnections result when addConnection mutates state concurrently (#293)', async () => {
    let resolveLoad: (val: ConnectionConfig[]) => void = () => {};
    vi.mocked(dbApi.getConnections).mockImplementationOnce(
      () =>
        new Promise<ConnectionConfig[]>((resolve) => {
          resolveLoad = resolve;
        })
    );
    vi.mocked(dbApi.saveConnection).mockResolvedValueOnce(undefined);

    const loadPromise = useConnectionStore.getState().loadConnections();
    const addedConn: ConnectionConfig = { ...mockConfig, id: 'conn-added', name: 'Added While Loading' };
    await useConnectionStore.getState().addConnection(addedConn);

    // Stale load resolves with old empty array — must NOT clobber conn-added
    resolveLoad([]);
    await loadPromise;

    expect(useConnectionStore.getState().connections.map((c) => c.id)).toEqual(['conn-added']);
  });

  it('preserves concurrent moveConnectionToFolder updates without stale snapshot clobbering (#293)', async () => {
    const conn1 = { ...mockConfig, id: 'c1', name: 'C1' };
    const conn2 = { ...mockConfig, id: 'c2', name: 'C2' };
    useConnectionStore.setState({ connections: [conn1, conn2] });

    let resolveFirst: () => void = () => {};
    vi.mocked(dbApi.saveConnection)
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockResolvedValueOnce(undefined);

    const p1 = useConnectionStore.getState().moveConnectionToFolder('c1', 'FolderA');
    const p2 = useConnectionStore.getState().moveConnectionToFolder('c2', 'FolderB');
    await p2;
    resolveFirst();
    await p1;

    const conns = useConnectionStore.getState().connections;
    expect(conns.find((c) => c.id === 'c1')?.folder).toBe('FolderA');
    expect(conns.find((c) => c.id === 'c2')?.folder).toBe('FolderB');
  });
});
