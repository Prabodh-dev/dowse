export type * from './types.js';

/**
 * Opens the store. better-sqlite3 is a native module, so it is loaded only here, with a dynamic
 * import, and only after the Node.js version check in cli.ts has passed.
 */
export async function openStore(dbPath: string): Promise<import('./types.js').Store> {
  const { SqliteStore } = await import('./sqlite.js');
  return new SqliteStore(dbPath);
}
