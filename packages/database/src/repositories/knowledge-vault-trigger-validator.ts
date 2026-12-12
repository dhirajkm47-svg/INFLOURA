import type Database from 'better-sqlite3';
import type {
  KnowledgeVaultIntegrityStatus,
  KnowledgeVaultRepairResult,
} from '../interfaces/knowledge-vault.interface.js';

export class SqlNormalizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SqlNormalizationError';
  }
}

export class TriggerStructuralMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TriggerStructuralMismatchError';
  }
}

export class UnsupportedSqliteRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedSqliteRuntimeError';
  }
}

export type KnowledgeVaultTriggerName =
  | 'kv_doc_ai'
  | 'kv_doc_ad'
  | 'kv_doc_au'
  | 'kv_chunk_ai'
  | 'kv_chunk_ad'
  | 'kv_chunk_au';

export const KNOWLEDGE_VAULT_TRIGGER_NAMES: readonly KnowledgeVaultTriggerName[] = Object.freeze([
  'kv_doc_ai',
  'kv_doc_ad',
  'kv_doc_au',
  'kv_chunk_ai',
  'kv_chunk_ad',
  'kv_chunk_au',
]);

export interface TriggerStructuralExpectation {
  timing: 'BEFORE' | 'AFTER' | 'INSTEAD OF';
  event: 'INSERT' | 'DELETE' | 'UPDATE';
  targetTable: 'knowledge_vault_documents' | 'knowledge_vault_chunks';
  updateOfColumns?: readonly string[];
}

export const KNOWLEDGE_VAULT_TRIGGER_EXPECTATIONS: Readonly<
  Record<KnowledgeVaultTriggerName, TriggerStructuralExpectation>
> = Object.freeze({
  kv_doc_ai: {
    timing: 'AFTER',
    event: 'INSERT',
    targetTable: 'knowledge_vault_documents',
  },
  kv_doc_ad: {
    timing: 'AFTER',
    event: 'DELETE',
    targetTable: 'knowledge_vault_documents',
  },
  kv_doc_au: {
    timing: 'AFTER',
    event: 'UPDATE',
    targetTable: 'knowledge_vault_documents',
    updateOfColumns: Object.freeze(['title', 'body_text', 'summary', 'tags']),
  },
  kv_chunk_ai: {
    timing: 'AFTER',
    event: 'INSERT',
    targetTable: 'knowledge_vault_chunks',
  },
  kv_chunk_ad: {
    timing: 'AFTER',
    event: 'DELETE',
    targetTable: 'knowledge_vault_chunks',
  },
  kv_chunk_au: {
    timing: 'AFTER',
    event: 'UPDATE',
    targetTable: 'knowledge_vault_chunks',
    updateOfColumns: Object.freeze(['chunk_text']),
  },
});

export const KNOWLEDGE_VAULT_TRIGGERS: Readonly<Record<KnowledgeVaultTriggerName, string>> =
  Object.freeze({
    kv_doc_ai: `CREATE TRIGGER IF NOT EXISTS kv_doc_ai AFTER INSERT ON knowledge_vault_documents BEGIN INSERT INTO knowledge_vault_documents_fts(rowid, title, body_text, summary, tags) VALUES (new.rowid, new.title, new.body_text, coalesce(new.summary, ''), coalesce(new.tags, '')); END;`,
    kv_doc_ad: `CREATE TRIGGER IF NOT EXISTS kv_doc_ad AFTER DELETE ON knowledge_vault_documents BEGIN INSERT INTO knowledge_vault_documents_fts(knowledge_vault_documents_fts, rowid, title, body_text, summary, tags) VALUES ('delete', old.rowid, old.title, old.body_text, coalesce(old.summary, ''), coalesce(old.tags, '')); END;`,
    kv_doc_au: `CREATE TRIGGER IF NOT EXISTS kv_doc_au AFTER UPDATE OF title, body_text, summary, tags ON knowledge_vault_documents BEGIN INSERT INTO knowledge_vault_documents_fts(knowledge_vault_documents_fts, rowid, title, body_text, summary, tags) VALUES ('delete', old.rowid, old.title, old.body_text, coalesce(old.summary, ''), coalesce(old.tags, '')); INSERT INTO knowledge_vault_documents_fts(rowid, title, body_text, summary, tags) VALUES (new.rowid, new.title, new.body_text, coalesce(new.summary, ''), coalesce(new.tags, '')); END;`,
    kv_chunk_ai: `CREATE TRIGGER IF NOT EXISTS kv_chunk_ai AFTER INSERT ON knowledge_vault_chunks BEGIN INSERT INTO knowledge_vault_chunks_fts(rowid, chunk_text) VALUES (new.rowid, new.chunk_text); END;`,
    kv_chunk_ad: `CREATE TRIGGER IF NOT EXISTS kv_chunk_ad AFTER DELETE ON knowledge_vault_chunks BEGIN INSERT INTO knowledge_vault_chunks_fts(knowledge_vault_chunks_fts, rowid, chunk_text) VALUES ('delete', old.rowid, old.chunk_text); END;`,
    kv_chunk_au: `CREATE TRIGGER IF NOT EXISTS kv_chunk_au AFTER UPDATE OF chunk_text ON knowledge_vault_chunks BEGIN INSERT INTO knowledge_vault_chunks_fts(knowledge_vault_chunks_fts, rowid, chunk_text) VALUES ('delete', old.rowid, old.chunk_text); INSERT INTO knowledge_vault_chunks_fts(rowid, chunk_text) VALUES (new.rowid, new.chunk_text); END;`,
  });

/**
 * Generic single-pass SQL normalizer.
 * Preserves string literals, quoted identifiers, and token separation while normalizing whitespace and comments.
 */
export function safeNormalizeSql(sql: string): string {
  if (typeof sql !== 'string') {
    throw new SqlNormalizationError('Input SQL must be a string');
  }

  let result = '';
  let i = 0;
  const len = sql.length;

  while (i < len) {
    const char = sql[i];
    const next = i + 1 < len ? sql[i + 1] : '';

    // 1. Single-quoted string literal: '...' (escaped as '')
    if (char === "'") {
      result += "'";
      i++;
      let closed = false;
      while (i < len) {
        if (sql[i] === "'") {
          if (i + 1 < len && sql[i + 1] === "'") {
            result += "''";
            i += 2;
            continue;
          } else {
            result += "'";
            i++;
            closed = true;
            break;
          }
        } else {
          result += sql[i];
          i++;
        }
      }
      if (!closed) {
        throw new SqlNormalizationError('Unterminated single-quoted string literal');
      }
      continue;
    }

    // 2. Double-quoted identifier: "..." (escaped as "")
    if (char === '"') {
      result += '"';
      i++;
      let closed = false;
      while (i < len) {
        if (sql[i] === '"') {
          if (i + 1 < len && sql[i + 1] === '"') {
            result += '""';
            i += 2;
            continue;
          } else {
            result += '"';
            i++;
            closed = true;
            break;
          }
        } else {
          result += sql[i];
          i++;
        }
      }
      if (!closed) {
        throw new SqlNormalizationError('Unterminated double-quoted identifier');
      }
      continue;
    }

    // 3. Backtick identifier: `...` (escaped as ``)
    if (char === '`') {
      result += '`';
      i++;
      let closed = false;
      while (i < len) {
        if (sql[i] === '`') {
          if (i + 1 < len && sql[i + 1] === '`') {
            result += '``';
            i += 2;
            continue;
          } else {
            result += '`';
            i++;
            closed = true;
            break;
          }
        } else {
          result += sql[i];
          i++;
        }
      }
      if (!closed) {
        throw new SqlNormalizationError('Unterminated backtick-quoted identifier');
      }
      continue;
    }

    // 4. Bracketed identifier: [...] (cannot escape close bracket in SQLite)
    if (char === '[') {
      result += '[';
      i++;
      let closed = false;
      while (i < len) {
        result += sql[i];
        if (sql[i] === ']') {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) {
        throw new SqlNormalizationError('Unterminated bracket-quoted identifier');
      }
      continue;
    }

    // 5. Line comments: -- ... (\n or \r) (supports CR-only, CRLF, LF)
    if (char === '-' && next === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n' && sql[i] !== '\r') i++;
      if (result.length > 0 && result[result.length - 1] !== ' ') {
        result += ' ';
      }
      continue;
    }

    // 6. Block comments: /* ... */ (guarantees token separation)
    if (char === '/' && next === '*') {
      i += 2;
      let closed = false;
      while (i + 1 < len) {
        if (sql[i] === '*' && sql[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) {
        throw new SqlNormalizationError('Unterminated block comment');
      }
      if (result.length > 0 && result[result.length - 1] !== ' ') {
        result += ' ';
      }
      continue;
    }

    // 7. Whitespace: collapse sequences to single space
    if (char === ' ' || char === '\t' || char === '\r' || char === '\n') {
      if (result.length > 0 && result[result.length - 1] !== ' ') {
        result += ' ';
      }
      i++;
      continue;
    }

    // 8. Normal SQL characters
    result += char;
    i++;
  }

  return result.replace(/;\s*$/, '').trim();
}

export interface Token {
  type: 'word' | 'string' | 'ident' | 'punct';
  val: string;
}

/**
 * Tokenizes SQL and independently verifies quote and identifier termination.
 */
export function tokenizeSql(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = sql.length;

  while (i < len) {
    const char = sql[i];
    if (!char) break;

    if (/\s/.test(char)) {
      i++;
      continue;
    }

    if (char === ',' || char === ';' || char === '.') {
      tokens.push({ type: 'punct', val: char });
      i++;
      continue;
    }

    // Single-quoted literal
    if (char === "'") {
      let val = "'";
      i++;
      let closed = false;
      while (i < len) {
        if (sql[i] === "'") {
          if (i + 1 < len && sql[i + 1] === "'") {
            val += "''";
            i += 2;
          } else {
            val += "'";
            i++;
            closed = true;
            break;
          }
        } else {
          val += sql[i];
          i++;
        }
      }
      if (!closed) throw new SqlNormalizationError('Unterminated single-quoted string literal');
      tokens.push({ type: 'string', val });
      continue;
    }

    // Double-quoted or backtick-quoted identifier
    if (char === '"' || char === '`') {
      const q = char;
      let val = q;
      i++;
      let closed = false;
      while (i < len) {
        if (sql[i] === q) {
          if (i + 1 < len && sql[i + 1] === q) {
            val += q + q;
            i += 2;
          } else {
            val += q;
            i++;
            closed = true;
            break;
          }
        } else {
          val += sql[i];
          i++;
        }
      }
      if (!closed) {
        throw new SqlNormalizationError(
          `Unterminated ${q === '"' ? 'double-quoted' : 'backtick-quoted'} identifier`
        );
      }
      tokens.push({ type: 'ident', val });
      continue;
    }

    // Bracket-quoted identifier
    if (char === '[') {
      let val = '[';
      i++;
      let closed = false;
      while (i < len) {
        val += sql[i];
        if (sql[i] === ']') {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) throw new SqlNormalizationError('Unterminated bracket-quoted identifier');
      tokens.push({ type: 'ident', val });
      continue;
    }

    // Words / keywords
    let word = '';
    while (
      i < len &&
      sql[i] !== undefined &&
      !/\s/.test(sql[i]!) &&
      sql[i] !== ',' &&
      sql[i] !== ';' &&
      sql[i] !== '.'
    ) {
      word += sql[i]!;
      i++;
    }
    tokens.push({ type: 'word', val: word });
  }

  return tokens;
}

export function validateSingleTriggerBoundaries(tokens: Token[]): {
  beginIdx: number;
  endIdx: number;
} {
  const beginIdx = tokens.findIndex((t) => t.type === 'word' && t.val.toUpperCase() === 'BEGIN');
  if (beginIdx === -1) throw new TriggerStructuralMismatchError('Trigger DDL missing BEGIN block');

  // Find matching END keyword token outside strings (scanning backward)
  let endIdx = -1;
  for (let i = tokens.length - 1; i > beginIdx; i--) {
    const t = tokens[i];
    if (t && t.type === 'word' && t.val.toUpperCase() === 'END') {
      endIdx = i;
      break;
    }
  }

  if (endIdx === -1) {
    throw new TriggerStructuralMismatchError('Trigger DDL missing matching END keyword block');
  }

  // Verify no trailing statements after END block
  let afterEndIdx = endIdx + 1;
  const nextToken = tokens[afterEndIdx];
  if (nextToken && nextToken.type === 'punct' && nextToken.val === ';') {
    afterEndIdx++;
  }

  if (afterEndIdx < tokens.length) {
    const trailingTokens = tokens
      .slice(afterEndIdx)
      .map((t) => t.val)
      .join(' ');
    throw new SqlNormalizationError(
      `Multiple SQL statements detected; content found after trigger END: ${trailingTokens}`
    );
  }

  return { beginIdx, endIdx };
}

function unquoteIdentifier(str: string): string {
  if (!str) return '';
  if (
    (str.startsWith('"') && str.endsWith('"')) ||
    (str.startsWith('`') && str.endsWith('`'))
  ) {
    const quoteChar = str[0]!;
    return str.slice(1, -1).replace(new RegExp(quoteChar + quoteChar, 'g'), quoteChar);
  }
  if (str.startsWith('[') && str.endsWith(']')) {
    return str.slice(1, -1);
  }
  return str;
}

export interface ParsedTriggerHeader {
  triggerName: string;
  timing: string;
  event: string;
  updateColumns?: string[] | undefined;
  targetTable: string;
}

export function parseTriggerHeaderTokens(tokens: Token[], beginIdx: number): ParsedTriggerHeader {
  let idx = 0;

  function nextToken(): Token {
    if (idx >= beginIdx) {
      throw new TriggerStructuralMismatchError('Unexpected end of tokens before BEGIN block');
    }
    const t = tokens[idx++];
    if (!t) {
      throw new TriggerStructuralMismatchError('Unexpected end of tokens before BEGIN block');
    }
    return t;
  }
  function peekToken(): Token | undefined {
    return idx < beginIdx ? tokens[idx] : undefined;
  }

  const t0 = nextToken();
  if (t0.type !== 'word' || t0.val.toUpperCase() !== 'CREATE') {
    throw new TriggerStructuralMismatchError("Statement must begin with 'CREATE'");
  }

  const t1 = nextToken();
  if (t1.type !== 'word' || t1.val.toUpperCase() !== 'TRIGGER') {
    throw new TriggerStructuralMismatchError("Expected 'TRIGGER' after 'CREATE'");
  }

  if (peekToken()?.type === 'word' && peekToken()?.val.toUpperCase() === 'IF') {
    nextToken(); // IF
    const tNot = nextToken();
    if (tNot.type !== 'word' || tNot.val.toUpperCase() !== 'NOT') {
      throw new TriggerStructuralMismatchError("Expected 'NOT' after 'IF'");
    }
    const tExists = nextToken();
    if (tExists.type !== 'word' || tExists.val.toUpperCase() !== 'EXISTS') {
      throw new TriggerStructuralMismatchError("Expected 'EXISTS' after 'IF NOT'");
    }
  }

  const rawNameToken = nextToken();
  const triggerName = unquoteIdentifier(rawNameToken.val);

  const timingToken = nextToken();
  let timing = timingToken.val.toUpperCase();
  if (timing === 'INSTEAD') {
    const tOf = nextToken();
    if (tOf.type !== 'word' || tOf.val.toUpperCase() !== 'OF') {
      throw new TriggerStructuralMismatchError("Expected 'OF' after 'INSTEAD'");
    }
    timing = 'INSTEAD OF';
  } else if (timing !== 'BEFORE' && timing !== 'AFTER') {
    throw new TriggerStructuralMismatchError(
      `Expected timing 'BEFORE', 'AFTER', or 'INSTEAD OF', got '${timing}'`
    );
  }

  const eventToken = nextToken();
  let event = eventToken.val.toUpperCase();
  let updateColumns: string[] | undefined;

  if (event === 'UPDATE') {
    if (peekToken()?.type === 'word' && peekToken()?.val.toUpperCase() === 'OF') {
      nextToken(); // OF
      updateColumns = [];
      const seenCols = new Set<string>();
      while (idx < beginIdx) {
        const colToken = nextToken();
        const colName = unquoteIdentifier(colToken.val).toLowerCase();
        if (seenCols.has(colName)) {
          throw new TriggerStructuralMismatchError(
            `Duplicate column '${colToken.val}' in UPDATE OF clause`
          );
        }
        seenCols.add(colName);
        updateColumns.push(colName);
        if (peekToken()?.type === 'punct' && peekToken()?.val === ',') {
          nextToken(); // consume ','
        } else {
          break;
        }
      }
    }
  } else if (event !== 'DELETE' && event !== 'INSERT') {
    throw new TriggerStructuralMismatchError(
      `Expected event 'INSERT', 'DELETE', or 'UPDATE', got '${event}'`
    );
  }

  const onToken = nextToken();
  if (onToken.type !== 'word' || onToken.val.toUpperCase() !== 'ON') {
    throw new TriggerStructuralMismatchError("Expected keyword 'ON' after trigger event");
  }

  const rawTableToken = nextToken();
  const targetTable = unquoteIdentifier(rawTableToken.val);

  if (peekToken()?.type === 'word' && peekToken()?.val.toUpperCase() === 'FOR') {
    nextToken(); // FOR
    const tEach = nextToken();
    if (tEach.type !== 'word' || tEach.val.toUpperCase() !== 'EACH') {
      throw new TriggerStructuralMismatchError("Expected 'EACH' after 'FOR'");
    }
    const tRow = nextToken();
    if (tRow.type !== 'word' || tRow.val.toUpperCase() !== 'ROW') {
      throw new TriggerStructuralMismatchError("Expected 'ROW' after 'FOR EACH'");
    }
  }

  if (peekToken()?.type === 'word' && peekToken()?.val.toUpperCase() === 'WHEN') {
    throw new TriggerStructuralMismatchError('Knowledge Vault triggers do not support WHEN clauses');
  }

  // Reject unexpected tokens between targetTable (or FOR EACH ROW) and BEGIN
  if (idx < beginIdx) {
    const extraTokens = tokens
      .slice(idx, beginIdx)
      .map((t) => t.val)
      .join(' ');
    throw new TriggerStructuralMismatchError(`Unexpected tokens before BEGIN: '${extraTokens}'`);
  }

  return {
    triggerName,
    timing,
    event,
    updateColumns,
    targetTable,
  };
}

export function safeNormalizeTriggerSql(sql: string): string {
  const normalized = safeNormalizeSql(sql);
  const tokens = tokenizeSql(normalized);
  validateSingleTriggerBoundaries(tokens);
  // SQLite omits 'IF NOT EXISTS' when persisting trigger definitions in sqlite_master/sqlite_schema.
  // Normalize 'CREATE TRIGGER IF NOT EXISTS' to 'CREATE TRIGGER' for reliable drift comparison.
  const headerNormalized = normalized.replace(
    /^CREATE\s+TRIGGER\s+IF\s+NOT\s+EXISTS\b/i,
    'CREATE TRIGGER'
  );
  return headerNormalized.replace(/;\s*$/, '');
}

export function verifyTriggerStructuralContract(
  triggerName: KnowledgeVaultTriggerName,
  sqlToVerify: string
): void {
  const expectation = KNOWLEDGE_VAULT_TRIGGER_EXPECTATIONS[triggerName];
  if (!expectation) {
    throw new TriggerStructuralMismatchError(
      `Trigger name '${triggerName}' is not in predefined allowlist.`
    );
  }

  const tokens = tokenizeSql(sqlToVerify);
  const { beginIdx } = validateSingleTriggerBoundaries(tokens);
  const parsed = parseTriggerHeaderTokens(tokens, beginIdx);

  if (parsed.triggerName !== triggerName) {
    throw new TriggerStructuralMismatchError(
      `Trigger name mismatch: expected '${triggerName}', but SQL defines '${parsed.triggerName}'.`
    );
  }

  if (parsed.targetTable !== expectation.targetTable) {
    throw new TriggerStructuralMismatchError(
      `Target table mismatch for '${triggerName}': expected '${expectation.targetTable}', but got '${parsed.targetTable}'.`
    );
  }

  if (parsed.timing !== expectation.timing) {
    throw new TriggerStructuralMismatchError(
      `Timing mismatch for '${triggerName}': expected '${expectation.timing}', but got '${parsed.timing}'.`
    );
  }

  if (parsed.event !== expectation.event) {
    throw new TriggerStructuralMismatchError(
      `Event mismatch for '${triggerName}': expected '${expectation.event}', but got '${parsed.event}'.`
    );
  }

  if (expectation.updateOfColumns) {
    if (!parsed.updateColumns) {
      throw new TriggerStructuralMismatchError(
        `Trigger '${triggerName}' requires UPDATE OF column list.`
      );
    }
    const expectedSet = new Set(expectation.updateOfColumns.map((c) => c.toLowerCase()));
    if (
      parsed.updateColumns.length !== expectation.updateOfColumns.length ||
      !parsed.updateColumns.every((col) => expectedSet.has(col))
    ) {
      throw new TriggerStructuralMismatchError(
        `Column set mismatch for '${triggerName}': expected [${expectation.updateOfColumns.join(
          ', '
        )}], got [${parsed.updateColumns.join(', ')}].`
      );
    }
  }
}

/**
 * Ensures that the authorized trigger is deployed.
 * CRITICAL SECURITY INVARIANT:
 * - Only the internally frozen constant KNOWLEDGE_VAULT_TRIGGERS[triggerName] is EVER passed to sqlite.exec().
 * - Existing trigger SQL from sqlite_master is inspected for drift but NEVER executed.
 */
export function ensureTrigger(
  sqlite: Database.Database,
  triggerName: KnowledgeVaultTriggerName
): { action: 'CREATED' | 'UPDATED' | 'NOOP' } {
  const frozenSql = KNOWLEDGE_VAULT_TRIGGERS[triggerName];
  if (!frozenSql) {
    throw new TriggerStructuralMismatchError(
      `Trigger '${triggerName}' is not an authorized Knowledge Vault trigger.`
    );
  }

  verifyTriggerStructuralContract(triggerName, frozenSql);

  const existingRow = sqlite
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?")
    .get(triggerName) as { sql: string } | undefined;

  const normalizedExpected = safeNormalizeTriggerSql(frozenSql);

  if (!existingRow) {
    sqlite.exec(frozenSql);
    return { action: 'CREATED' };
  }

  // Inspect existing trigger for drift (NEVER execute existingRow.sql)
  const normalizedExisting = safeNormalizeTriggerSql(existingRow.sql);
  if (normalizedExisting !== normalizedExpected) {
    sqlite.exec(`DROP TRIGGER IF EXISTS ${triggerName};`);
    sqlite.exec(frozenSql); // ONLY executes frozen constant
    return { action: 'UPDATED' };
  }

  return { action: 'NOOP' };
}

// Module-scoped capability cache keyed by Database connection
const connectionFts5Cache = new WeakMap<Database.Database, boolean>();

/**
 * Probes whether the SQLite connection natively supports FTS5.
 * On unexpected errors, preserves original error object identity and code.
 */
export function isFts5Available(sqlite: Database.Database): boolean {
  const probeTableName = `temp._fts5_probe_${Date.now()}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  let tableCreated = false;

  try {
    sqlite.exec(`CREATE VIRTUAL TABLE ${probeTableName} USING fts5(probe_col);`);
    tableCreated = true;
    return true;
  } catch (err: any) {
    const message = err?.message || String(err);
    // Narrow classification: genuinely absent FTS5 module
    if (/\bno such module:\s*fts5\b/i.test(message)) {
      return false;
    }
    // For all unexpected failures (e.g. SQLITE_BUSY, SQLITE_IOERR), rethrow original error object directly
    throw err;
  } finally {
    if (tableCreated) {
      try {
        sqlite.exec(`DROP TABLE ${probeTableName};`);
      } catch (cleanupErr: any) {
        console.warn(
          `[KnowledgeVault] Warning: Failed to drop temporary probe table ${probeTableName}:`,
          cleanupErr?.message
        );
      }
    }
  }
}

export function getCachedFts5Capability(sqlite: Database.Database): boolean {
  const cached = connectionFts5Cache.get(sqlite);
  if (cached !== undefined) {
    return cached;
  }

  const available = isFts5Available(sqlite);
  connectionFts5Cache.set(sqlite, available);
  return available;
}

export function setCachedFts5Capability(sqlite: Database.Database, available: boolean): void {
  connectionFts5Cache.set(sqlite, available);
}

export interface KnowledgeVaultMigrationResult {
  fts5Enabled: boolean;
  ftsDocsCreated: boolean;
  ftsChunksCreated: boolean;
  docRebuildExecuted: boolean;
  chunkRebuildExecuted: boolean;
  triggersUpdated: number;
}

/**
 * Executes the Step 72 SQLite FTS5 Knowledge Vault schema migration.
 * Fails fast with UnsupportedSqliteRuntimeError if FTS5 is unavailable.
 */
export function migrateStep72KnowledgeVault(
  sqlite: Database.Database
): KnowledgeVaultMigrationResult {
  const fts5Available = isFts5Available(sqlite);
  setCachedFts5Capability(sqlite, fts5Available);

  if (!fts5Available) {
    throw new UnsupportedSqliteRuntimeError(
      'Infloura V1 requires SQLite compiled with the FTS5 module enabled (-DSQLITE_ENABLE_FTS5=1). ' +
        'Knowledge Vault virtual tables and synchronization triggers cannot be initialized on this runtime.'
    );
  }

  return sqlite.transaction(() => {
    // 1. Create Canonical Tables (Always created)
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
      CREATE UNIQUE INDEX IF NOT EXISTS knowledge_vault_doc_canonical_url_uniq_idx 
        ON knowledge_vault_documents (canonical_url);
      CREATE INDEX IF NOT EXISTS knowledge_vault_doc_content_hash_idx 
        ON knowledge_vault_documents (content_hash);
      CREATE INDEX IF NOT EXISTS knowledge_vault_doc_domain_idx 
        ON knowledge_vault_documents (domain);
      CREATE INDEX IF NOT EXISTS knowledge_vault_doc_retrieved_idx 
        ON knowledge_vault_documents (retrieved_at);

      CREATE TABLE IF NOT EXISTS knowledge_vault_chunks (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES knowledge_vault_documents(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        char_offset_start INTEGER NOT NULL,
        char_offset_end INTEGER NOT NULL,
        chunk_hash TEXT NOT NULL,
        chunk_text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS knowledge_vault_chunks_doc_chunk_uniq_idx 
        ON knowledge_vault_chunks (document_id, chunk_index);
      CREATE INDEX IF NOT EXISTS knowledge_vault_chunks_doc_idx 
        ON knowledge_vault_chunks (document_id);
      CREATE INDEX IF NOT EXISTS knowledge_vault_chunks_hash_idx 
        ON knowledge_vault_chunks (chunk_hash);
    `);

    // Legacy sanitization: strips historical delimiters from documents AND chunks
    sqlite.exec(`
      UPDATE knowledge_vault_documents
      SET
        title = replace(replace(title, char(2), ''), char(3), ''),
        body_text = replace(replace(body_text, char(2), ''), char(3), ''),
        summary = CASE WHEN summary IS NOT NULL THEN replace(replace(summary, char(2), ''), char(3), '') ELSE NULL END
      WHERE instr(title, char(2)) > 0 OR instr(title, char(3)) > 0
         OR instr(body_text, char(2)) > 0 OR instr(body_text, char(3)) > 0
         OR (summary IS NOT NULL AND (instr(summary, char(2)) > 0 OR instr(summary, char(3)) > 0));

      UPDATE knowledge_vault_chunks
      SET chunk_text = replace(replace(chunk_text, char(2), ''), char(3), '')
      WHERE instr(chunk_text, char(2)) > 0 OR instr(chunk_text, char(3)) > 0;
    `);

    // 2. Virtual Table Drift Detection & Reconciliation (Documents)
    let docRebuildRequired = false;
    const existingDocVtab = sqlite
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'knowledge_vault_documents_fts'"
      )
      .get() as { sql: string } | undefined;

    const expectedDocVtabSql = `
      CREATE VIRTUAL TABLE knowledge_vault_documents_fts USING fts5(
        title,
        body_text,
        summary,
        tags,
        content='knowledge_vault_documents',
        content_rowid='rowid',
        tokenize = 'porter unicode61 remove_diacritics 2'
      )
    `;

    if (!existingDocVtab) {
      sqlite.exec(expectedDocVtabSql);
      docRebuildRequired = true;
    } else if (safeNormalizeSql(existingDocVtab.sql) !== safeNormalizeSql(expectedDocVtabSql)) {
      sqlite.exec(`
        DROP TRIGGER IF EXISTS kv_doc_ai;
        DROP TRIGGER IF EXISTS kv_doc_ad;
        DROP TRIGGER IF EXISTS kv_doc_au;
        DROP TABLE IF EXISTS knowledge_vault_documents_fts;
      `);
      sqlite.exec(expectedDocVtabSql);
      docRebuildRequired = true;
    }

    // 3. Virtual Table Drift Detection & Reconciliation (Chunks)
    let chunkRebuildRequired = false;
    const existingChunkVtab = sqlite
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'knowledge_vault_chunks_fts'"
      )
      .get() as { sql: string } | undefined;

    const expectedChunkVtabSql = `
      CREATE VIRTUAL TABLE knowledge_vault_chunks_fts USING fts5(
        chunk_text,
        content='knowledge_vault_chunks',
        content_rowid='rowid',
        tokenize = 'porter unicode61 remove_diacritics 2'
      )
    `;

    if (!existingChunkVtab) {
      sqlite.exec(expectedChunkVtabSql);
      chunkRebuildRequired = true;
    } else if (safeNormalizeSql(existingChunkVtab.sql) !== safeNormalizeSql(expectedChunkVtabSql)) {
      sqlite.exec(`
        DROP TRIGGER IF EXISTS kv_chunk_ai;
        DROP TRIGGER IF EXISTS kv_chunk_ad;
        DROP TRIGGER IF EXISTS kv_chunk_au;
        DROP TABLE IF EXISTS knowledge_vault_chunks_fts;
      `);
      sqlite.exec(expectedChunkVtabSql);
      chunkRebuildRequired = true;
    }

    // 4. Ensure Synchronization Triggers using frozen constants ONLY
    let triggersUpdated = 0;

    for (const name of KNOWLEDGE_VAULT_TRIGGER_NAMES) {
      const res = ensureTrigger(sqlite, name);
      if (res.action !== 'NOOP') {
        triggersUpdated++;
        if (name.startsWith('kv_doc_')) docRebuildRequired = true;
        if (name.startsWith('kv_chunk_')) chunkRebuildRequired = true;
      }
    }

    // 5. Unconditional Rebuild Execution
    let docRebuildExecuted = false;
    let chunkRebuildExecuted = false;

    if (docRebuildRequired) {
      sqlite.exec(
        "INSERT INTO knowledge_vault_documents_fts(knowledge_vault_documents_fts) VALUES('rebuild');"
      );
      sqlite
        .prepare(
          "INSERT INTO knowledge_vault_documents_fts(knowledge_vault_documents_fts, rank) VALUES('integrity-check', 1);"
        )
        .run();
      docRebuildExecuted = true;
    }

    if (chunkRebuildRequired) {
      sqlite.exec(
        "INSERT INTO knowledge_vault_chunks_fts(knowledge_vault_chunks_fts) VALUES('rebuild');"
      );
      sqlite
        .prepare(
          "INSERT INTO knowledge_vault_chunks_fts(knowledge_vault_chunks_fts, rank) VALUES('integrity-check', 1);"
        )
        .run();
      chunkRebuildExecuted = true;
    }

    return {
      fts5Enabled: true,
      ftsDocsCreated: !existingDocVtab,
      ftsChunksCreated: !existingChunkVtab,
      docRebuildExecuted,
      chunkRebuildExecuted,
      triggersUpdated,
    };
  })();
}

/**
 * Checks external-content integrity using FTS5 integrity-check with rank=1.
 */
export function checkKnowledgeVaultIntegrity(
  sqlite: Database.Database
): KnowledgeVaultIntegrityStatus {
  let docFtsValid = false;
  let chunkFtsValid = false;

  try {
    sqlite.exec(
      "INSERT INTO knowledge_vault_documents_fts(knowledge_vault_documents_fts, rank) VALUES('integrity-check', 1);"
    );
    docFtsValid = true;
  } catch (err: any) {
    return {
      isValid: false,
      docFtsValid: false,
      chunkFtsValid: false,
      error: `Document FTS5 external content mismatch: ${err?.message}`,
    };
  }

  try {
    sqlite.exec(
      "INSERT INTO knowledge_vault_chunks_fts(knowledge_vault_chunks_fts, rank) VALUES('integrity-check', 1);"
    );
    chunkFtsValid = true;
  } catch (err: any) {
    return {
      isValid: false,
      docFtsValid: true,
      chunkFtsValid: false,
      error: `Chunk FTS5 external content mismatch: ${err?.message}`,
    };
  }

  return {
    isValid: docFtsValid && chunkFtsValid,
    docFtsValid,
    chunkFtsValid,
  };
}

/**
 * Atomically rebuilds and verifies targeted FTS indexes inside an isolated transaction.
 */
export function repairKnowledgeVault(
  sqlite: Database.Database,
  target: 'all' | 'documents' | 'chunks' = 'all'
): KnowledgeVaultRepairResult {
  const start = performance.now();
  let docsRepaired = false;
  let chunksRepaired = false;

  return sqlite.transaction(() => {
    // 1. Rebuild targeted indexes
    if (target === 'all' || target === 'documents') {
      sqlite.exec(
        "INSERT INTO knowledge_vault_documents_fts(knowledge_vault_documents_fts) VALUES('rebuild');"
      );
      docsRepaired = true;
    }
    if (target === 'all' || target === 'chunks') {
      sqlite.exec(
        "INSERT INTO knowledge_vault_chunks_fts(knowledge_vault_chunks_fts) VALUES('rebuild');"
      );
      chunksRepaired = true;
    }

    // 2. Mandatory Verification INSIDE transaction boundary
    // If rank=1 integrity check fails, SQLite throws, immediately rolling back the rebuild!
    if (target === 'all' || target === 'documents') {
      sqlite.exec(
        "INSERT INTO knowledge_vault_documents_fts(knowledge_vault_documents_fts, rank) VALUES('integrity-check', 1);"
      );
    }
    if (target === 'all' || target === 'chunks') {
      sqlite.exec(
        "INSERT INTO knowledge_vault_chunks_fts(knowledge_vault_chunks_fts, rank) VALUES('integrity-check', 1);"
      );
    }

    return {
      target,
      docsRepaired,
      chunksRepaired,
      verified: true,
      durationMs: performance.now() - start,
    };
  })();
}
