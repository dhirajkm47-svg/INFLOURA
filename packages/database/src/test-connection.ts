import fs from 'node:fs';
import path from 'node:path';
import { createDatabaseClient, initializeSchema } from './client.js';
import * as schema from './schema/index.js';
import { eq } from 'drizzle-orm';

/**
 * Database Smoke Test & Verification Utility
 */
export async function runDatabaseSmokeTest(): Promise<{
  success: boolean;
  driverType: string;
  journalMode: string;
  insertedId: string;
  retrievedTitle: string;
}> {
  const testDir = path.resolve('./.infloura/test-db');
  const testDbPath = path.join(testDir, `smoke-test-${Date.now()}.db`);

  const instance = createDatabaseClient({
    dbPath: testDbPath,
    wal: true,
  });

  try {
    // 1. Verify WAL mode via pragma
    const pragmaResult = instance.sqlite.pragma('journal_mode', { simple: true }) as string;

    // 2. Initialize schema tables
    initializeSchema(instance);

    // 3. Perform test insert via Drizzle ORM
    const testSignal: schema.InsertRawSignalRow = {
      id: `sig_test_${Date.now()}`,
      sourceType: 'RSS',
      sourceUrl: 'https://example.com/feed/1',
      title: 'Smoke Test Trend Signal',
      content: 'Sample content payload for testing SQLite and Drizzle connection',
      capturedAt: new Date().toISOString(),
      metadata: { environment: 'smoke-test', testPassed: true },
    };

    await instance.db.insert(schema.rawSignals).values(testSignal);

    // 4. Perform test select via Drizzle ORM
    const [retrieved] = await instance.db
      .select()
      .from(schema.rawSignals)
      .where(eq(schema.rawSignals.id, testSignal.id));

    if (!retrieved || retrieved.title !== testSignal.title) {
      throw new Error(`Data verification mismatch: expected ${testSignal.title}, got ${retrieved?.title}`);
    }

    return {
      success: true,
      driverType: instance.driverType,
      journalMode: String(pragmaResult).toLowerCase(),
      insertedId: retrieved.id,
      retrievedTitle: retrieved.title,
    };
  } finally {
    // Clean up
    instance.close();
    try {
      if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
      const walPath = `${testDbPath}-wal`;
      const shmPath = `${testDbPath}-shm`;
      if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
      if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
      if (fs.existsSync(testDir)) fs.rmdirSync(testDir);
    } catch {
      // Ignore file cleanup errors in test
    }
  }
}

// Allow direct execution via tsx / node
if (process.argv[1]?.endsWith('test-connection.ts') || process.argv[1]?.endsWith('test-connection.js')) {
  runDatabaseSmokeTest()
    .then((result) => {
      console.log('Database Smoke Test PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Database Smoke Test FAILED:', err);
      process.exit(1);
    });
}
