import type { ConnectionConfig } from '../types/db';
import { dbApi } from '../api/db';
import { useConnectionStore } from '../stores/connectionStore';
import { useSchemaStore } from '../stores/schemaStore';
import { openTableListTab } from '../components/sidebar/tabHelpers';

const SQLITE_EXT_REGEX = /\.(?:db|sqlite|sqlite3|db3)$/i;

export function isSqliteDatabaseFile(filePath: string): boolean {
  if (!filePath || typeof filePath !== 'string') return false;
  return SQLITE_EXT_REGEX.test(filePath.trim());
}

export interface OpenDroppedSqliteResult {
  connection: ConnectionConfig;
  isNew: boolean;
}

export async function openDroppedSqliteFile(
  filePath: string
): Promise<OpenDroppedSqliteResult | null> {
  const cleanPath = filePath.trim();
  if (!isSqliteDatabaseFile(cleanPath)) return null;

  const connStore = useConnectionStore.getState();
  const existing = connStore.connections.find(
    (c) => c.driver === 'sqlite' && c.database === cleanPath
  );

  let targetConn: ConnectionConfig;
  let isNew = false;

  if (existing) {
    targetConn = existing;
  } else {
    const fileName = cleanPath.split(/[\\/]/).pop() || 'SQLite DB';
    const baseName = fileName.replace(SQLITE_EXT_REGEX, '') || fileName;
    targetConn = {
      id: `sqlite-drop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: baseName,
      driver: 'sqlite',
      database: cleanPath,
    };
    await connStore.addConnection(targetConn);
    isNew = true;
  }

  const initTabId = `drop-init-${targetConn.id}`;
  await dbApi.openSession(targetConn.id, initTabId);
  try {
    connStore.markConnected(targetConn.id);
    connStore.setActiveConnection(targetConn.id);

    void useSchemaStore.getState().fetchSchemaTree(targetConn.id);
    openTableListTab({ connectionId: targetConn.id });
  } finally {
    // Release the temporary init session so SQLite does not hold a file lock until disconnect.
    await dbApi.closeSession(initTabId).catch(() => {});
  }

  return { connection: targetConn, isNew };
}
