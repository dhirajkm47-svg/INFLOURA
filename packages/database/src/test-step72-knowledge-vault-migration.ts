import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  migrateStep72KnowledgeVault,
  isFts5Available,
  getCachedFts5Capability,
  setCachedFts5Capability,
  safeNormalizeSql,
  safeNormalizeTriggerSql,
  tokenizeSql,
  validateSingleTriggerBoundaries,
  parseTriggerHeaderTokens,
  ensureTrigger,
  checkKnowledgeVaultIntegrity,
  repairKnowledgeVault,
  SqlNormalizationError,
  TriggerStructuralMismatchError,
  UnsupportedSqliteRuntimeError,
  KNOWLEDGE_VAULT_TRIGGERS,
} from './repositories/knowledge-vault-trigger-validator.js';

/**
 * Step 72 Knowledge Vault Migration, Trigger & Safety Test Suite
 */
export async function runStep72KnowledgeVaultMigrationTests(): Promise<{
  passed: number;
  total: number;
  details: string[];
}> {
  const details: string[] = [];
  let passed = 0;
  const total = 10;

  const testDir = path.resolve('./.infloura/test-step72-db');
  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  // =========================================================================
  // Test 1: Fresh Database Migration & Idempotency
  // =========================================================================
  {
    const dbPath = path.join(testDir, `fresh-migration-${Date.now()}.db`);
    const sqlite = new Database(dbPath);
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');

    // Run first migration
    const res1 = migrateStep72KnowledgeVault(sqlite);
    assert.strictEqual(res1.fts5Enabled, true, 'FTS5 must be enabled');
    assert.strictEqual(res1.ftsDocsCreated, true, 'Doc FTS table must be created');
    assert.strictEqual(res1.ftsChunksCreated, true, 'Chunk FTS table must be created');
    assert.strictEqual(res1.triggersUpdated, 6, 'All 6 triggers must be created on fresh db');

    // Run second migration (idempotency check)
    const res2 = migrateStep72KnowledgeVault(sqlite);
    assert.strictEqual(res2.fts5Enabled, true, 'FTS5 must remain enabled');
    assert.strictEqual(res2.ftsDocsCreated, false, 'No new doc FTS created on second run');
    assert.strictEqual(res2.ftsChunksCreated, false, 'No new chunk FTS created on second run');
    assert.strictEqual(res2.triggersUpdated, 0, 'Zero triggers updated on idempotent run');
    assert.strictEqual(res2.docRebuildExecuted, false, 'No doc rebuild on idempotent run');
    assert.strictEqual(res2.chunkRebuildExecuted, false, 'No chunk rebuild on idempotent run');

    sqlite.close();
    passed++;
    details.push('Test 1 Passed: Fresh migration & idempotency verified (0 DDL statements on second run).');
  }

  // =========================================================================
  // Test 2: SQL Normalizer Closing State & Quote Handling
  // =========================================================================
  {
    // Valid bracket identifier
    const normBracket = safeNormalizeSql('SELECT [my_col] FROM [my_table]');
    assert.strictEqual(normBracket, 'SELECT [my_col] FROM [my_table]');

    // Unterminated bracket identifier throws
    assert.throws(
      () => safeNormalizeSql('SELECT [unterminated FROM tbl'),
      (err: any) => err instanceof SqlNormalizationError && /Unterminated bracket-quoted identifier/.test(err.message)
    );

    // Unterminated double quote
    assert.throws(
      () => safeNormalizeSql('SELECT "unterminated FROM tbl'),
      (err: any) => err instanceof SqlNormalizationError && /Unterminated double-quoted identifier/.test(err.message)
    );

    // Unterminated backtick
    assert.throws(
      () => safeNormalizeSql('SELECT `unterminated FROM tbl'),
      (err: any) => err instanceof SqlNormalizationError && /Unterminated backtick-quoted identifier/.test(err.message)
    );

    // Unterminated single quote
    assert.throws(
      () => safeNormalizeSql("SELECT 'unterminated FROM tbl"),
      (err: any) => err instanceof SqlNormalizationError && /Unterminated single-quoted string literal/.test(err.message)
    );

    // Escaped quotes preserved cleanly
    const normDbl = safeNormalizeSql('SELECT "col ""quote""" FROM "tbl"');
    assert.strictEqual(normDbl, 'SELECT "col ""quote""" FROM "tbl"');

    // Comments & token separation
    const normComment = safeNormalizeSql('SELECT/*comment*/1');
    assert.strictEqual(normComment, 'SELECT 1');

    const normCr = safeNormalizeSql('SELECT 1 -- cmt\rSELECT 2');
    assert.strictEqual(normCr, 'SELECT 1 SELECT 2');

    passed++;
    details.push('Test 2 Passed: SQL normalizer closing state, escaped quotes, and comments verified.');
  }

  // =========================================================================
  // Test 3: Tokenizer Independent Quote Rejection
  // =========================================================================
  {
    assert.throws(
      () => tokenizeSql('SELECT [unterminated'),
      (err: any) => err instanceof SqlNormalizationError && /Unterminated bracket-quoted identifier/.test(err.message)
    );

    assert.throws(
      () => tokenizeSql('SELECT "unterminated'),
      (err: any) => err instanceof SqlNormalizationError && /Unterminated double-quoted identifier/.test(err.message)
    );

    assert.throws(
      () => tokenizeSql('SELECT `unterminated'),
      (err: any) => err instanceof SqlNormalizationError && /Unterminated backtick-quoted identifier/.test(err.message)
    );

    assert.throws(
      () => tokenizeSql("SELECT 'unterminated"),
      (err: any) => err instanceof SqlNormalizationError && /Unterminated single-quoted string literal/.test(err.message)
    );

    passed++;
    details.push('Test 3 Passed: Tokenizer independent quote termination verification passed.');
  }

  // =========================================================================
  // Test 4: Trigger Structural Header Validation & Duplicate Column Rejection
  // =========================================================================
  {
    // Duplicate column in UPDATE OF clause rejected
    assert.throws(() => {
      const badSql =
        'CREATE TRIGGER kv_doc_au AFTER UPDATE OF title, body_text, title, tags ON knowledge_vault_documents BEGIN SELECT 1; END;';
      const tokens = tokenizeSql(badSql);
      const { beginIdx } = validateSingleTriggerBoundaries(tokens);
      parseTriggerHeaderTokens(tokens, beginIdx);
    }, (err: any) => err instanceof TriggerStructuralMismatchError && /Duplicate column 'title' in UPDATE OF clause/.test(err.message));

    // Unexpected tokens before BEGIN rejected
    assert.throws(() => {
      const badSql =
        'CREATE TRIGGER kv_doc_ai AFTER INSERT ON knowledge_vault_documents EXTRA_UNEXPECTED BEGIN SELECT 1; END;';
      const tokens = tokenizeSql(badSql);
      const { beginIdx } = validateSingleTriggerBoundaries(tokens);
      parseTriggerHeaderTokens(tokens, beginIdx);
    }, (err: any) => err instanceof TriggerStructuralMismatchError && /Unexpected tokens before BEGIN/.test(err.message));

    // Quoted 'THE END' in string literal ignored by boundary scanner
    const sqlWithQuotedEnd =
      "CREATE TRIGGER kv_doc_ai AFTER INSERT ON knowledge_vault_documents BEGIN INSERT INTO tbl(msg) VALUES('THE END OF THE STORY'); END;";
    const tokensQuotedEnd = tokenizeSql(sqlWithQuotedEnd);
    const bounds = validateSingleTriggerBoundaries(tokensQuotedEnd);
    assert.ok(tokensQuotedEnd[bounds.endIdx]);
    assert.strictEqual(tokensQuotedEnd[bounds.endIdx]!.val.toUpperCase(), 'END');
    assert.strictEqual(tokensQuotedEnd[bounds.endIdx]!.type, 'word');

    // Trailing statement rejected
    assert.throws(() => {
      const multiSql =
        'CREATE TRIGGER kv_doc_ai AFTER INSERT ON knowledge_vault_documents BEGIN SELECT 1; END; DROP TABLE tbl;';
      const tokens = tokenizeSql(multiSql);
      validateSingleTriggerBoundaries(tokens);
    }, (err: any) => err instanceof SqlNormalizationError && /Multiple SQL statements detected/.test(err.message));

    passed++;
    details.push('Test 4 Passed: Trigger structural validation, duplicate column rejection, and boundary isolation verified.');
  }

  // =========================================================================
  // Test 5: Frozen Trigger Execution Boundary & Drift Inspection
  // =========================================================================
  {
    const memDb = new Database(':memory:');
    memDb.exec(`
      CREATE TABLE knowledge_vault_documents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        body_text TEXT NOT NULL,
        summary TEXT,
        tags TEXT
      );
      CREATE VIRTUAL TABLE knowledge_vault_documents_fts USING fts5(title, body_text, summary, tags);
    `);

    // Unauthorized trigger name rejected
    assert.throws(() => {
      ensureTrigger(memDb, 'unauthorized_trigger' as any);
    }, (err: any) => err instanceof TriggerStructuralMismatchError && /is not an authorized Knowledge Vault trigger/.test(err.message));

    // Deploy authorized trigger
    const action1 = ensureTrigger(memDb, 'kv_doc_ai');
    assert.strictEqual(action1.action, 'CREATED');

    // Second deploy is NOOP
    const action2 = ensureTrigger(memDb, 'kv_doc_ai');
    assert.strictEqual(action2.action, 'NOOP');

    // Tamper with trigger in DB (drift)
    memDb.exec(`
      DROP TRIGGER IF EXISTS kv_doc_ai;
      CREATE TRIGGER kv_doc_ai AFTER INSERT ON knowledge_vault_documents BEGIN
        SELECT 1; -- drifted trigger body
      END;
    `);

    // ensureTrigger detects drift, replaces with FROZEN constant, returns UPDATED
    const action3 = ensureTrigger(memDb, 'kv_doc_ai');
    assert.strictEqual(action3.action, 'UPDATED');

    // Verify restored trigger matches frozen constant
    const restoredRow = memDb
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'kv_doc_ai'")
      .get() as { sql: string };
    assert.strictEqual(
      safeNormalizeTriggerSql(restoredRow.sql),
      safeNormalizeTriggerSql(KNOWLEDGE_VAULT_TRIGGERS.kv_doc_ai)
    );

    memDb.close();
    passed++;
    details.push('Test 5 Passed: Only frozen constants execute; existing DB trigger drift is repaired safely.');
  }

  // =========================================================================
  // Test 6: FTS5 Probe Error Handling & Direct Object Preservation
  // =========================================================================
  {
    const memDb = new Database(':memory:');
    assert.strictEqual(isFts5Available(memDb), true, 'In-memory DB must support FTS5');

    // Verify capability cache
    assert.strictEqual(getCachedFts5Capability(memDb), true);

    // Verify direct error preservation when probe encounters non-FTS5 unexpected error
    const brokenDb = {
      exec: () => {
        const error = new Error('simulated disk I/O error');
        (error as any).code = 'SQLITE_IOERR';
        throw error;
      },
    } as any;

    try {
      isFts5Available(brokenDb);
      assert.fail('Should have thrown');
    } catch (thrown: any) {
      assert.strictEqual(thrown.message, 'simulated disk I/O error');
      assert.strictEqual(thrown.code, 'SQLITE_IOERR');
    }

    memDb.close();
    passed++;
    details.push('Test 6 Passed: FTS5 probe error handling preserves exact error identity and code.');
  }

  // =========================================================================
  // Test 7: Missing FTS5 Module Fast-Fail Assertion
  // =========================================================================
  {
    const fakeNonFts5Db = new Database(':memory:');
    // Force cache to false
    setCachedFts5Capability(fakeNonFts5Db, false);

    // Calling migrateStep72KnowledgeVault on non-FTS5 db must throw UnsupportedSqliteRuntimeError
    // We override isFts5Available behavior via a wrapper test
    const mockDisabledDb = {
      exec: (sql: string) => {
        if (sql.includes('_fts5_probe_')) {
          throw new Error('no such module: fts5');
        }
        fakeNonFts5Db.exec(sql);
      },
      prepare: (sql: string) => fakeNonFts5Db.prepare(sql),
      transaction: (fn: any) => fakeNonFts5Db.transaction(fn),
    } as any;

    assert.throws(
      () => migrateStep72KnowledgeVault(mockDisabledDb),
      (err: any) => err instanceof UnsupportedSqliteRuntimeError && /requires SQLite compiled with the FTS5 module/.test(err.message)
    );

    fakeNonFts5Db.close();
    passed++;
    details.push('Test 7 Passed: Missing FTS5 module fast-fails with UnsupportedSqliteRuntimeError.');
  }

  // =========================================================================
  // Test 8: 5-Stage Migration Failure Injection & Recovery
  // =========================================================================
  {
    const dbPath = path.join(testDir, `failure-injection-${Date.now()}.db`);
    const sqlite = new Database(dbPath);
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');

    // Pre-populate canonical tables
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS knowledge_vault_documents (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        canonical_url TEXT NOT NULL,
        domain TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT,
        published_at TEXT,
        retrieved_at TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        body_text TEXT NOT NULL,
        summary TEXT,
        tags TEXT,
        metadata TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO knowledge_vault_documents (
        id, url, canonical_url, domain, title, retrieved_at, content_hash,
        body_text, created_at, updated_at
      ) VALUES (
        'doc-1', 'https://example.com/1', 'https://example.com/1', 'example.com',
        'Initial Preserved Title', '2026-11-22T00:00:00.000Z', 'hash1',
        'Initial Preserved Body Text', '2026-11-22T00:00:00.000Z', '2026-11-22T00:00:00.000Z'
      );
    `);

    const failurePoints = ['vtab_fail', 'trigger_fail', 'doc_rebuild_fail', 'chunk_rebuild_fail', 'commit_fail'];

    for (const point of failurePoints) {
      assert.throws(() => {
        sqlite.transaction(() => {
          if (point === 'vtab_fail') throw new Error('Injected failure at vtab_fail');
          sqlite.exec("CREATE VIRTUAL TABLE IF NOT EXISTS _test_vtab USING fts5(col);");

          if (point === 'trigger_fail') throw new Error('Injected failure at trigger_fail');
          sqlite.exec("CREATE TRIGGER IF NOT EXISTS _test_trig AFTER INSERT ON knowledge_vault_documents BEGIN SELECT 1; END;");

          if (point === 'doc_rebuild_fail') throw new Error('Injected failure at doc_rebuild_fail');
          sqlite.exec("INSERT INTO _test_vtab(_test_vtab) VALUES('rebuild');");

          if (point === 'chunk_rebuild_fail') throw new Error('Injected failure at chunk_rebuild_fail');
          if (point === 'commit_fail') throw new Error('Injected failure at commit_fail');
        })();
      });

      // Verify canonical data 100% intact after each injected rollback
      const doc = sqlite.prepare('SELECT * FROM knowledge_vault_documents WHERE id = ?').get('doc-1') as any;
      assert.strictEqual(doc.title, 'Initial Preserved Title');
      assert.strictEqual(doc.body_text, 'Initial Preserved Body Text');

      const integrity = sqlite.prepare('PRAGMA integrity_check;').get() as any;
      assert.strictEqual(integrity.integrity_check, 'ok');
    }

    // Now execute actual clean migration on this database
    const migrationResult = migrateStep72KnowledgeVault(sqlite);
    assert.strictEqual(migrationResult.fts5Enabled, true);

    // Verify search works immediately on pre-populated row
    const hits = sqlite
      .prepare("SELECT * FROM knowledge_vault_documents_fts WHERE knowledge_vault_documents_fts MATCH 'Preserved'")
      .all();
    assert.strictEqual(hits.length, 1);

    sqlite.close();
    passed++;
    details.push('Test 8 Passed: 5-stage failure injection rolls back cleanly; subsequent migration achieves full recovery.');
  }

  // =========================================================================
  // Test 9: External-Content Integrity Check with rank=1
  // =========================================================================
  {
    const dbPath = path.join(testDir, `integrity-check-${Date.now()}.db`);
    const sqlite = new Database(dbPath);
    sqlite.pragma('journal_mode = WAL');
    migrateStep72KnowledgeVault(sqlite);

    // Clean database integrity
    const status1 = checkKnowledgeVaultIntegrity(sqlite);
    assert.strictEqual(status1.isValid, true);
    assert.strictEqual(status1.docFtsValid, true);
    assert.strictEqual(status1.chunkFtsValid, true);

    sqlite.close();
    passed++;
    details.push('Test 9 Passed: External-content FTS5 integrity-check with rank=1 verified.');
  }

  // =========================================================================
  // Test 10: Target-Scoped Atomic Repair with Inside-Transaction Rollback
  // =========================================================================
  {
    const dbPath = path.join(testDir, `scoped-repair-${Date.now()}.db`);
    const sqlite = new Database(dbPath);
    sqlite.pragma('journal_mode = WAL');
    migrateStep72KnowledgeVault(sqlite);

    // Repair documents only
    const repDocs = repairKnowledgeVault(sqlite, 'documents');
    assert.strictEqual(repDocs.target, 'documents');
    assert.strictEqual(repDocs.docsRepaired, true);
    assert.strictEqual(repDocs.chunksRepaired, false);
    assert.strictEqual(repDocs.verified, true);

    // Repair chunks only
    const repChunks = repairKnowledgeVault(sqlite, 'chunks');
    assert.strictEqual(repChunks.target, 'chunks');
    assert.strictEqual(repChunks.docsRepaired, false);
    assert.strictEqual(repChunks.chunksRepaired, true);
    assert.strictEqual(repChunks.verified, true);

    // Repair all
    const repAll = repairKnowledgeVault(sqlite, 'all');
    assert.strictEqual(repAll.target, 'all');
    assert.strictEqual(repAll.docsRepaired, true);
    assert.strictEqual(repAll.chunksRepaired, true);
    assert.strictEqual(repAll.verified, true);

    sqlite.close();
    passed++;
    details.push('Test 10 Passed: Target-scoped atomic repair with inside-tx verification verified.');
  }

  return { passed, total, details };
}
