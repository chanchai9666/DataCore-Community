import { create } from 'zustand';
import type { ConnectionConfig, ServerProfile } from '../types/db';
import { dbApi } from '../api/db';

export interface ConnectionStoreState {
  connections: ConnectionConfig[];
  activeConnectionId: string | null;
  connectedConnectionIds: string[];
  serverProfiles: Record<string, ServerProfile>;
  loading: boolean;
  error: string | null;
  loadConnections: () => Promise<void>;
  setActiveConnection: (id: string | null) => void;
  addConnection: (connection: ConnectionConfig, password?: string) => Promise<void>;
  duplicateConnection: (sourceConnectionId: string, newName?: string) => Promise<ConnectionConfig>;
  removeConnection: (id: string) => Promise<void>;
  setConnections: (connections: ConnectionConfig[]) => void;
  markConnected: (connectionId: string) => void;
  markDisconnected: (connectionId: string) => void;
  setServerProfile: (connectionId: string, profile: ServerProfile | null) => void;
  fetchServerProfile: (connectionId: string) => Promise<void>;
  moveConnectionToFolder: (connectionId: string, folder?: string) => Promise<void>;
  renameFolderInConnections: (oldName: string, newName: string) => Promise<void>;
  removeFolderFromConnections: (folderName: string) => Promise<void>;
}

// Monotonic version counter preventing stale loadConnections() responses from overwriting newer mutations
let storeVersion = 0;

export const useConnectionStore = create<ConnectionStoreState>((set, get) => ({
  connections: [],
  activeConnectionId: null,
  connectedConnectionIds: [],
  serverProfiles: {},
  loading: false,
  error: null,

  loadConnections: async () => {
    const reqVersion = ++storeVersion;
    set({ loading: true, error: null });
    try {
      const connections = await dbApi.getConnections();
      if (storeVersion !== reqVersion) {
        return;
      }
      set({ connections, loading: false });
    } catch (err: unknown) {
      if (storeVersion !== reqVersion) {
        return;
      }
      set({
        error: err instanceof Error ? err.message : String(err),
        loading: false,
      });
    }
  },

  setActiveConnection: (id: string | null) => {
    set({ activeConnectionId: id });
  },

  addConnection: async (connection: ConnectionConfig, password?: string) => {
    await dbApi.saveConnection(connection, password);
    storeVersion += 1;
    const sanitized = { ...connection };
    set((state) => {
      const index = state.connections.findIndex((c) => c.id === sanitized.id);
      if (index >= 0) {
        const updated = [...state.connections];
        updated[index] = sanitized;
        return { connections: updated };
      }
      return { connections: [...state.connections, sanitized] };
    });
  },

  removeConnection: async (id: string) => {
    await dbApi.deleteConnection(id);
    storeVersion += 1;
    set((state) => {
      const nextProfiles = { ...state.serverProfiles };
      delete nextProfiles[id];
      return {
        connections: state.connections.filter((c) => c.id !== id),
        activeConnectionId: state.activeConnectionId === id ? null : state.activeConnectionId,
        connectedConnectionIds: state.connectedConnectionIds.filter((connId) => connId !== id),
        serverProfiles: nextProfiles,
      };
    });
  },

  duplicateConnection: async (sourceConnectionId: string, newName?: string) => {
    const duplicated = await dbApi.duplicateConnection(sourceConnectionId, newName);
    storeVersion += 1;
    set((state) => ({
      connections: [...state.connections, duplicated],
    }));
    return duplicated;
  },

  setConnections: (connections: ConnectionConfig[]) => {
    storeVersion += 1;
    set({ connections });
  },

  markConnected: (connectionId: string) => {
    set((state) => {
      if (state.connectedConnectionIds.includes(connectionId)) {
        return state;
      }
      return {
        connectedConnectionIds: [...state.connectedConnectionIds, connectionId],
      };
    });
    void get().fetchServerProfile(connectionId);
  },

  markDisconnected: (connectionId: string) => {
    set((state) => {
      const nextProfiles = { ...state.serverProfiles };
      delete nextProfiles[connectionId];
      return {
        connectedConnectionIds: state.connectedConnectionIds.filter((id) => id !== connectionId),
        serverProfiles: nextProfiles,
      };
    });
  },

  setServerProfile: (connectionId: string, profile: ServerProfile | null) => {
    set((state) => {
      const nextProfiles = { ...state.serverProfiles };
      if (profile) {
        nextProfiles[connectionId] = profile;
      } else {
        delete nextProfiles[connectionId];
      }
      return { serverProfiles: nextProfiles };
    });
  },

  fetchServerProfile: async (connectionId: string) => {
    if (typeof dbApi.getServerProfile !== 'function') return;
    const profile = await dbApi.getServerProfile(connectionId);
    if (profile && get().connectedConnectionIds.includes(connectionId)) {
      get().setServerProfile(connectionId, profile);
    }
  },

  moveConnectionToFolder: async (connectionId: string, folder?: string) => {
    const target = get().connections.find((c) => c.id === connectionId);
    if (!target) return;
    const cleanFolder = folder?.trim() || undefined;
    const updated: ConnectionConfig = { ...target, folder: cleanFolder };
    await dbApi.saveConnection(updated);
    storeVersion += 1;
    // Functional update merges into latest state so concurrent moves/adds/removes are never lost
    set((state) => ({
      connections: state.connections.map((c) =>
        c.id === connectionId ? { ...c, folder: cleanFolder } : c
      ),
    }));
  },

  renameFolderInConnections: async (oldName: string, newName: string) => {
    const affected = get().connections.filter((c) => c.folder === oldName);
    const cleanNew = newName.trim() || undefined;
    for (const conn of affected) {
      const latest = get().connections.find((c) => c.id === conn.id);
      if (!latest || latest.folder !== oldName) continue;
      const updated = { ...latest, folder: cleanNew };
      await dbApi.saveConnection(updated);
      storeVersion += 1;
      set((state) => ({
        connections: state.connections.map((c) =>
          c.id === conn.id ? { ...c, folder: cleanNew } : c
        ),
      }));
    }
  },

  removeFolderFromConnections: async (folderName: string) => {
    const affected = get().connections.filter((c) => c.folder === folderName);
    for (const conn of affected) {
      const latest = get().connections.find((c) => c.id === conn.id);
      if (!latest || latest.folder !== folderName) continue;
      const updated = { ...latest, folder: undefined };
      await dbApi.saveConnection(updated);
      storeVersion += 1;
      set((state) => ({
        connections: state.connections.map((c) =>
          c.id === conn.id ? { ...c, folder: undefined } : c
        ),
      }));
    }
  },
}));
