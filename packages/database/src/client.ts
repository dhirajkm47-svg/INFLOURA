import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema/index.js';
import { migrateStep72KnowledgeVault } from './repositories/knowledge-vault-trigger-validator.js';
import { migrateSocialIntegrations } from './migrations/step5d-social-migration.js';
import {
  STATIC_INSTAFLOW_BRAND_PROFILE,
  DEFAULT_INSTAFLOW_PERSONAS,
} from '@infloura/schemas';

export interface DatabaseClientOptions {
  dbPath?: string;
  wal?: boolean;
  busyTimeout?: number;
  foreignKeys?: boolean;
}

export type InflouraDatabase = BetterSQLite3Database<typeof schema>;
export type SqliteDatabase = Database.Database;

export interface DatabaseInstance {
  db: InflouraDatabase;
  sqlite: Database.Database;
  driverType: 'better-sqlite3';
  pragma: (sql: string) => unknown;
  exec: (sql: string) => void;
  close: () => void;
}

export const DEFAULT_DB_PATH = './.infloura/infloura.db';
export const DEFAULT_BUSY_TIMEOUT = 5000;

/**
 * Creates and configures a SQLite connection using better-sqlite3 with Drizzle ORM.
 */
export function createDatabaseClient(options?: DatabaseClientOptions): DatabaseInstance {
  const dbPath =
    options?.dbPath ||
    process.env.INFLOURA_DB_PATH ||
    process.env.DATABASE_URL ||
    DEFAULT_DB_PATH;

  const isMemory = dbPath === ':memory:';

  if (!isMemory) {
    const dir = path.dirname(path.resolve(dbPath));
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const sqlite = new Database(dbPath);

  if (!isMemory && options?.wal !== false) {
    sqlite.pragma('journal_mode = WAL');
  }
  sqlite.pragma(`busy_timeout = ${options?.busyTimeout ?? DEFAULT_BUSY_TIMEOUT}`);
  sqlite.pragma('synchronous = NORMAL');
  if (options?.foreignKeys !== false) {
    sqlite.pragma('foreign_keys = ON');
  }

  const db = drizzle(sqlite, { schema });

  return {
    db,
    sqlite,
    driverType: 'better-sqlite3',
    pragma: (sql: string) => sqlite.pragma(sql),
    exec: (sql: string) => sqlite.exec(sql),
    close: () => sqlite.close(),
  };
}

export class DuplicateBaselineCohortError extends Error {
  constructor(
    public readonly duplicates: Array<{
      channel: string;
      cohort_key: string;
      count: number;
      ids: string;
    }>
  ) {
    const details = duplicates
      .map(
        (d) =>
          `  - Channel: ${d.channel}, CohortKey: "${d.cohort_key}", Count: ${d.count} (Row IDs: ${d.ids})`
      )
      .join('\n');
    super(
      `Cannot apply unique index 'baselines_channel_cohort_uniq_idx': pre-existing duplicate baseline cohort entries detected in table 'baseline_benchmarks'.\n` +
        `Automated merging cannot be semantically justified without operator review because metrics and sample windows differ across records.\n` +
        `Please resolve or consolidate duplicate cohort records before initializing the unique index:\n${details}`
    );
    this.name = 'DuplicateBaselineCohortError';
  }
}

export interface InvalidOutboxPayloadDiagnostic {
  id: string;
  reason:
    | 'MALFORMED_JSON'
    | 'MISSING_PAYLOAD_OBJECT'
    | 'MISSING_IDEMPOTENCY_KEY'
    | 'INVALID_IDEMPOTENCY_KEY_FORMAT'
    | 'IDEMPOTENCY_KEY_MISMATCH';
  details: string;
}

export class InvalidLegacyOutboxExecutionPayloadError extends Error {
  constructor(public readonly invalidRows: InvalidOutboxPayloadDiagnostic[]) {
    const details = invalidRows
      .map((r) => `  - Row ID: "${r.id}", Reason: ${r.reason} (${r.details})`)
      .join('\n');
    super(
      `Cannot validate/backfill outbox idempotency keys: detected ${invalidRows.length} invalid EXECUTE_MARKETING_ACTION record(s) in instaflow_outbox_events:\n${details}\n` +
      `Refusing to invent keys, mutate payloads, or silently continue with un-indexed execution records. Please inspect or archive invalid rows before reapplying migration.`
    );
    this.name = 'InvalidLegacyOutboxExecutionPayloadError';
  }
}

export class DuplicateOutboxIdempotencyKeyError extends Error {
  constructor(
    public readonly duplicates: Array<{
      idempotency_key: string;
      count: number;
      ids: string;
    }>
  ) {
    const details = duplicates
      .map((d) => `  - Key: "${d.idempotency_key}", Count: ${d.count} (Row IDs: ${d.ids})`)
      .join('\n');
    super(
      `Cannot apply unique index "outbox_idempotency_key_uniq_idx": pre-existing duplicate idempotency keys detected in instaflow_outbox_events for EXECUTE_MARKETING_ACTION:\n${details}\nRefusing to silently drop or corrupt records.`
    );
    this.name = 'DuplicateOutboxIdempotencyKeyError';
  }
}

export interface ConsolidateBaselineOptions {
  archiveTableName?: string;
}

/**
 * Idempotently and safely consolidates pre-existing duplicate baseline cohorts.
 * Archives all duplicate entries into baseline_benchmarks_history to prevent historical data loss,
 * then merges non-null metrics into the newest primary row and removes superseded rows.
 */
export function consolidateBaselineDuplicates(
  client: { sqlite: Database.Database },
  options?: ConsolidateBaselineOptions
): { consolidatedCohorts: number; archivedRows: number } {
  const archiveTable = options?.archiveTableName || 'baseline_benchmarks_history';
  const now = new Date().toISOString();

  const tx = client.sqlite.transaction(() => {
    // 1. Create history archive table if not exists
    client.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS ${archiveTable} (
        id TEXT PRIMARY KEY,
        baseline_type TEXT NOT NULL,
        channel TEXT NOT NULL,
        cohort_key TEXT NOT NULL,
        sample_count INTEGER NOT NULL,
        window_days INTEGER NOT NULL,
        metrics TEXT NOT NULL,
        calculated_at TEXT NOT NULL,
        archived_at TEXT NOT NULL,
        archive_reason TEXT NOT NULL
      );
    `);

    // 2. Find duplicate cohorts
    const duplicateCohorts = client.sqlite
      .prepare(
        `SELECT channel, cohort_key, COUNT(*) as count
         FROM baseline_benchmarks
         GROUP BY channel, cohort_key
         HAVING count > 1`
      )
      .all() as Array<{ channel: string; cohort_key: string; count: number }>;

    let archivedRows = 0;

    for (const dup of duplicateCohorts) {
      const rows = client.sqlite
        .prepare(
          `SELECT * FROM baseline_benchmarks
           WHERE channel = ? AND cohort_key = ?
           ORDER BY calculated_at DESC, id DESC`
        )
        .all(dup.channel, dup.cohort_key) as Array<{
        id: string;
        baseline_type: string;
        channel: string;
        cohort_key: string;
        sample_count: number;
        window_days: number;
        metrics: string;
        calculated_at: string;
      }>;

      const primaryRow = rows[0]!;
      const supersededRows = rows.slice(1);

      const archiveStmt = client.sqlite.prepare(`
        INSERT OR REPLACE INTO ${archiveTable} (
          id, baseline_type, channel, cohort_key, sample_count, window_days, metrics, calculated_at, archived_at, archive_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const r of rows) {
        archiveStmt.run(
          r.id,
          r.baseline_type,
          r.channel,
          r.cohort_key,
          r.sample_count,
          r.window_days,
          r.metrics,
          r.calculated_at,
          now,
          r.id === primaryRow.id ? 'ACTIVE_CONSOLIDATED_SOURCE' : 'SUPERSEDED_DUPLICATE'
        );
      }

      let primaryMetrics: Record<string, unknown> = {};
      try {
        primaryMetrics = JSON.parse(primaryRow.metrics);
      } catch {
        // Fallback to empty
      }

      let maxSampleCount = primaryRow.sample_count;
      for (const sub of supersededRows) {
        if (sub.sample_count > maxSampleCount) maxSampleCount = sub.sample_count;
        try {
          const subMetrics = JSON.parse(sub.metrics);
          for (const [k, v] of Object.entries(subMetrics)) {
            if (primaryMetrics[k] === undefined && v !== null) {
              primaryMetrics[k] = v;
            }
          }
        } catch {
          // Ignore parse errors on malformed sub-metrics
        }
      }

      client.sqlite
        .prepare(
          `UPDATE baseline_benchmarks
           SET sample_count = ?, metrics = ?
           WHERE id = ?`
        )
        .run(maxSampleCount, JSON.stringify(primaryMetrics), primaryRow.id);

      const deleteStmt = client.sqlite.prepare('DELETE FROM baseline_benchmarks WHERE id = ?');
      for (const sub of supersededRows) {
        deleteStmt.run(sub.id);
        archivedRows++;
      }
    }

    return { consolidatedCohorts: duplicateCohorts.length, archivedRows };
  });

  return tx();
}

/**
 * Ensures core tables and indexes are initialized in the target SQLite database
 */
export function initializeSchema(client: {
  exec: (sql: string) => void;
  sqlite?: Database.Database;
} | Database.Database): void {
  const sqlite = (client as any)?.sqlite ?? (typeof (client as any)?.transaction === 'function' ? (client as any) : undefined);
  if (!sqlite || typeof sqlite.transaction !== 'function' || typeof (client as any)?.exec !== 'function') {
    throw new Error(
      'Unsupported database driver: Infloura V1 requires a better-sqlite3 Database instance for transactional schema migrations and idempotency enforcement.'
    );
  }

  client.exec(`
    CREATE TABLE IF NOT EXISTS raw_signals (
      id TEXT PRIMARY KEY,
      source_type TEXT NOT NULL,
      source_url TEXT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      metadata TEXT
    );
    CREATE INDEX IF NOT EXISTS raw_signals_captured_at_idx ON raw_signals (captured_at);
    CREATE INDEX IF NOT EXISTS raw_signals_source_type_idx ON raw_signals (source_type);

    CREATE TABLE IF NOT EXISTS trends (
      id TEXT PRIMARY KEY,
      signal_id TEXT NOT NULL REFERENCES raw_signals(id),
      status TEXT NOT NULL,
      topic TEXT NOT NULL,
      summary TEXT NOT NULL,
      keywords TEXT NOT NULL,
      keyword_velocity REAL NOT NULL,
      audience_relevance REAL NOT NULL,
      freshness_decay REAL NOT NULL,
      composite_score REAL NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS trends_status_idx ON trends (status);
    CREATE INDEX IF NOT EXISTS trends_composite_score_idx ON trends (composite_score);
    CREATE INDEX IF NOT EXISTS trends_created_at_idx ON trends (created_at);

    CREATE TABLE IF NOT EXISTS marketing_opportunities (
      id TEXT PRIMARY KEY,
      trend_id TEXT REFERENCES trends(id),
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      angle TEXT NOT NULL,
      target_audience TEXT NOT NULL,
      content_pillar TEXT NOT NULL,
      relevance REAL NOT NULL,
      instaflow_alignment REAL NOT NULL,
      virality_potential REAL NOT NULL,
      execution_feasibility REAL NOT NULL,
      composite_score REAL NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS opportunities_status_idx ON marketing_opportunities (status);
    CREATE INDEX IF NOT EXISTS opportunities_composite_score_idx ON marketing_opportunities (composite_score);
    CREATE INDEX IF NOT EXISTS opportunities_created_at_idx ON marketing_opportunities (created_at);

    CREATE TABLE IF NOT EXISTS content_drafts (
      id TEXT PRIMARY KEY,
      opportunity_id TEXT REFERENCES marketing_opportunities(id),
      platform TEXT NOT NULL,
      format TEXT NOT NULL,
      status TEXT NOT NULL,
      hook TEXT NOT NULL,
      body TEXT NOT NULL,
      call_to_action TEXT,
      hashtags TEXT NOT NULL,
      visual_suggestions TEXT NOT NULL,
      media_asset TEXT,
      media_filename TEXT,
      payload_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS content_drafts_status_idx ON content_drafts (status);
    CREATE INDEX IF NOT EXISTS content_drafts_platform_idx ON content_drafts (platform);
    CREATE INDEX IF NOT EXISTS content_drafts_created_at_idx ON content_drafts (created_at);

    CREATE TABLE IF NOT EXISTS approval_requests (
      id TEXT PRIMARY KEY,
      draft_id TEXT NOT NULL,
      action_type TEXT NOT NULL,
      payload TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      status TEXT NOT NULL,
      reviewer_feedback TEXT,
      approved_by TEXT,
      approved_at TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS approval_requests_status_idx ON approval_requests (status);
    CREATE INDEX IF NOT EXISTS approval_requests_draft_id_idx ON approval_requests (draft_id);
    CREATE INDEX IF NOT EXISTS approval_requests_created_at_idx ON approval_requests (created_at);

    CREATE TABLE IF NOT EXISTS approval_audit_entries (
      id TEXT PRIMARY KEY,
      approval_id TEXT NOT NULL REFERENCES approval_requests(id) ON DELETE CASCADE,
      previous_status TEXT NOT NULL,
      new_status TEXT NOT NULL,
      actor TEXT NOT NULL,
      metadata TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS approval_audit_approval_id_idx ON approval_audit_entries (approval_id);
    CREATE INDEX IF NOT EXISTS approval_audit_created_at_idx ON approval_audit_entries (created_at);

    CREATE TABLE IF NOT EXISTS instaflow_outbox_events (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      claim_token TEXT,
      claim_epoch INTEGER NOT NULL DEFAULT 0,
      owner_instance_id TEXT NOT NULL DEFAULT '',
      lease_expires_at TEXT,
      quarantined_at TEXT,
      quarantine_reason TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL DEFAULT 5,
      last_attempt_at TEXT,
      next_attempt_at TEXT,
      error_log TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS outbox_status_next_attempt_idx ON instaflow_outbox_events (status, next_attempt_at);
    CREATE INDEX IF NOT EXISTS outbox_created_at_idx ON instaflow_outbox_events (created_at);

    CREATE TABLE IF NOT EXISTS marketing_cycles (
      id TEXT PRIMARY KEY,
      trigger_type TEXT NOT NULL,
      correlation_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'CREATED',
      current_stage TEXT NOT NULL DEFAULT 'RESEARCH',
      active_policy_version_id TEXT,
      idempotency_key TEXT NOT NULL UNIQUE,
      research_signal_ids TEXT NOT NULL,
      trend_signal_ids TEXT NOT NULL,
      opportunity_ids TEXT NOT NULL,
      strategy_plan_id TEXT,
      generated_content_draft_ids TEXT NOT NULL,
      approval_request_ids TEXT NOT NULL,
      outbox_message_ids TEXT NOT NULL,
      observation_ids TEXT NOT NULL,
      evaluation_ids TEXT NOT NULL,
      learning_ids TEXT NOT NULL,
      proposal_ids TEXT NOT NULL,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      paused_at TEXT,
      failure_reason TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      stream_epoch INTEGER NOT NULL DEFAULT 1,
      metadata TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketing_cycles_state_idx ON marketing_cycles (state);
    CREATE INDEX IF NOT EXISTS marketing_cycles_current_stage_idx ON marketing_cycles (current_stage);
    CREATE INDEX IF NOT EXISTS marketing_cycles_correlation_id_idx ON marketing_cycles (correlation_id);
    CREATE INDEX IF NOT EXISTS marketing_cycles_created_at_idx ON marketing_cycles (created_at);

    CREATE TABLE IF NOT EXISTS cycle_stages (
      id TEXT PRIMARY KEY,
      cycle_id TEXT NOT NULL,
      stage_type TEXT NOT NULL,
      sequence_order INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      idempotency_key TEXT NOT NULL,
      input_references TEXT NOT NULL,
      output_references TEXT NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      started_at TEXT,
      completed_at TEXT,
      last_heartbeat_at TEXT,
      error_name TEXT,
      error_message TEXT,
      is_retryable INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS cycle_stages_cycle_id_idx ON cycle_stages (cycle_id);
    CREATE INDEX IF NOT EXISTS cycle_stages_stage_type_idx ON cycle_stages (stage_type);
    CREATE INDEX IF NOT EXISTS cycle_stages_status_idx ON cycle_stages (status);
    CREATE INDEX IF NOT EXISTS cycle_stages_idempotency_key_idx ON cycle_stages (idempotency_key);

    CREATE TABLE IF NOT EXISTS cycle_events (
      id TEXT PRIMARY KEY,
      cycle_id TEXT NOT NULL,
      stage_type TEXT,
      event_type TEXT NOT NULL,
      correlation_id TEXT NOT NULL,
      actor_type TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      timestamp TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cycle_events_cycle_id_idx ON cycle_events (cycle_id);
    CREATE INDEX IF NOT EXISTS cycle_events_event_type_idx ON cycle_events (event_type);
    CREATE INDEX IF NOT EXISTS cycle_events_correlation_id_idx ON cycle_events (correlation_id);
    CREATE INDEX IF NOT EXISTS cycle_events_timestamp_idx ON cycle_events (timestamp);

    CREATE TABLE IF NOT EXISTS marketing_cycle_locks (
      lock_key TEXT PRIMARY KEY,
      cycle_id TEXT NOT NULL,
      owner_instance_id TEXT NOT NULL DEFAULT '',
      owner_process_epoch INTEGER NOT NULL DEFAULT 1,
      lock_epoch INTEGER NOT NULL DEFAULT 1,
      is_held INTEGER NOT NULL DEFAULT 0,
      acquired_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketing_cycle_locks_cycle_id_idx ON marketing_cycle_locks (cycle_id);
    CREATE INDEX IF NOT EXISTS marketing_cycle_locks_expires_at_idx ON marketing_cycle_locks (expires_at);

    CREATE TABLE IF NOT EXISTS marketing_schedules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      interval_ms INTEGER,
      cron_expression TEXT,
      scope TEXT NOT NULL,
      trigger_type TEXT NOT NULL DEFAULT 'SCHEDULED_CRON',
      max_stage_attempts INTEGER NOT NULL DEFAULT 3,
      metadata TEXT,
      last_run_at TEXT,
      next_run_at TEXT,
      last_cycle_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketing_schedules_enabled_next_idx ON marketing_schedules (enabled, next_run_at);
    CREATE INDEX IF NOT EXISTS marketing_schedules_created_at_idx ON marketing_schedules (created_at);

    CREATE TABLE IF NOT EXISTS worker_heartbeats (
      worker_id TEXT PRIMARY KEY,
      worker_type TEXT NOT NULL,
      hostname TEXT NOT NULL,
      pid INTEGER NOT NULL,
      status TEXT NOT NULL,
      started_at TEXT NOT NULL,
      last_heartbeat_at TEXT NOT NULL,
      active_cycle_ids TEXT NOT NULL,
      active_jobs_count INTEGER NOT NULL DEFAULT 0,
      concurrency_limit INTEGER NOT NULL DEFAULT 2,
      metadata TEXT
    );
    CREATE INDEX IF NOT EXISTS worker_heartbeats_type_status_idx ON worker_heartbeats (worker_type, status);
    CREATE INDEX IF NOT EXISTS worker_heartbeats_last_heartbeat_idx ON worker_heartbeats (last_heartbeat_at);

    CREATE TABLE IF NOT EXISTS worker_process_leases (
      role TEXT PRIMARY KEY,
      owner_instance_id TEXT NOT NULL,
      process_id INTEGER NOT NULL,
      hostname TEXT NOT NULL,
      lease_epoch INTEGER NOT NULL DEFAULT 1,
      lease_expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS worker_process_leases_role_exp_idx ON worker_process_leases (role, lease_expires_at);

    CREATE TABLE IF NOT EXISTS marketing_learnings (
      id TEXT PRIMARY KEY,
      learning_category TEXT NOT NULL,
      scope TEXT NOT NULL,
      observation_summary TEXT NOT NULL,
      insight_statement TEXT NOT NULL,
      recommendation_statement TEXT NOT NULL,
      confidence_level TEXT NOT NULL,
      sample_size INTEGER NOT NULL,
      supporting_evaluation_ids TEXT NOT NULL,
      learning_status TEXT NOT NULL DEFAULT 'ACTIVE',
      evidence_grade TEXT,
      superseded_by_learning_id TEXT,
      contradicted_by_learning_id TEXT,
      valid_until TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS marketing_learnings_category_idx ON marketing_learnings (learning_category);
    CREATE INDEX IF NOT EXISTS marketing_learnings_status_idx ON marketing_learnings (learning_status);
    CREATE INDEX IF NOT EXISTS marketing_learnings_created_at_idx ON marketing_learnings (created_at);

    CREATE TABLE IF NOT EXISTS measurement_observations (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      action_id TEXT,
      external_reference_id TEXT,
      channel TEXT NOT NULL,
      metric_name TEXT NOT NULL,
      metric_category TEXT NOT NULL,
      metric_value REAL,
      unit TEXT NOT NULL,
      provenance TEXT NOT NULL,
      quality_status TEXT NOT NULL DEFAULT 'VALID',
      quality_reason TEXT,
      raw_payload TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS measurement_obs_idempotency_idx ON measurement_observations (idempotency_key);
    CREATE INDEX IF NOT EXISTS measurement_obs_action_id_idx ON measurement_observations (action_id);
    CREATE INDEX IF NOT EXISTS measurement_obs_channel_metric_idx ON measurement_observations (channel, metric_name);
    CREATE INDEX IF NOT EXISTS measurement_obs_recorded_at_idx ON measurement_observations (recorded_at);

    CREATE TABLE IF NOT EXISTS performance_evaluations (
      id TEXT PRIMARY KEY,
      action_id TEXT NOT NULL,
      content_id TEXT,
      content_version INTEGER,
      strategy_id TEXT,
      opportunity_id TEXT,
      funnel_stage TEXT NOT NULL,
      primary_metric TEXT NOT NULL,
      primary_metric_value REAL,
      baseline_value REAL,
      relative_lift REAL,
      performance_grade TEXT NOT NULL,
      evidence_strength TEXT NOT NULL,
      supporting_observation_ids TEXT NOT NULL,
      evaluated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS perf_eval_action_id_idx ON performance_evaluations (action_id);
    CREATE INDEX IF NOT EXISTS perf_eval_strategy_id_idx ON performance_evaluations (strategy_id);
    CREATE INDEX IF NOT EXISTS perf_eval_grade_idx ON performance_evaluations (performance_grade);

    CREATE TABLE IF NOT EXISTS marketing_experiments (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      hypothesis TEXT NOT NULL,
      primary_metric TEXT NOT NULL,
      secondary_metrics TEXT NOT NULL,
      funnel_stage TEXT NOT NULL,
      channel TEXT NOT NULL,
      minimum_sample_size INTEGER NOT NULL DEFAULT 30,
      variants TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      winner_variant_id TEXT,
      outcome_confidence TEXT NOT NULL DEFAULT 'INSUFFICIENT_DATA',
      summary TEXT NOT NULL,
      start_date TEXT,
      end_date TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS experiments_status_idx ON marketing_experiments (status);
    CREATE INDEX IF NOT EXISTS experiments_channel_idx ON marketing_experiments (channel);

    CREATE TABLE IF NOT EXISTS baseline_benchmarks (
      id TEXT PRIMARY KEY,
      baseline_type TEXT NOT NULL,
      channel TEXT NOT NULL,
      cohort_key TEXT NOT NULL,
      sample_count INTEGER NOT NULL DEFAULT 0,
      window_days INTEGER NOT NULL DEFAULT 30,
      metrics TEXT NOT NULL,
      calculated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS optimization_proposals (
      id TEXT PRIMARY KEY,
      target_type TEXT NOT NULL,
      target_scope TEXT NOT NULL,
      current_configuration TEXT NOT NULL,
      proposed_configuration TEXT NOT NULL,
      supporting_learning_ids TEXT NOT NULL,
      supporting_evaluation_ids TEXT NOT NULL,
      evidence_summary TEXT NOT NULL,
      rationale TEXT NOT NULL,
      expected_impact TEXT NOT NULL,
      confidence TEXT NOT NULL,
      risk_level TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      approval_request_id TEXT,
      rollback_configuration TEXT NOT NULL,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS opt_prop_target_type_idx ON optimization_proposals (target_type);
    CREATE INDEX IF NOT EXISTS opt_prop_status_idx ON optimization_proposals (status);
    CREATE INDEX IF NOT EXISTS opt_prop_created_at_idx ON optimization_proposals (created_at);

    CREATE TABLE IF NOT EXISTS optimization_policy_versions (
      id TEXT PRIMARY KEY,
      version_number INTEGER NOT NULL,
      target_type TEXT NOT NULL,
      scope TEXT NOT NULL,
      configuration TEXT NOT NULL,
      configuration_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      proposal_id TEXT,
      parent_version_id TEXT,
      activated_by TEXT NOT NULL,
      activated_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS opt_policy_target_type_idx ON optimization_policy_versions (target_type);
    CREATE INDEX IF NOT EXISTS opt_policy_status_idx ON optimization_policy_versions (status);
    CREATE INDEX IF NOT EXISTS opt_policy_version_idx ON optimization_policy_versions (version_number);
    CREATE UNIQUE INDEX IF NOT EXISTS opt_policy_target_version_uniq_idx ON optimization_policy_versions (target_type, version_number);

    CREATE TABLE IF NOT EXISTS optimization_audit_logs (
      id TEXT PRIMARY KEY,
      policy_id TEXT,
      proposal_id TEXT,
      action_type TEXT NOT NULL,
      actor_type TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      details TEXT NOT NULL,
      timestamp TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS opt_audit_policy_id_idx ON optimization_audit_logs (policy_id);
    CREATE INDEX IF NOT EXISTS opt_audit_proposal_id_idx ON optimization_audit_logs (proposal_id);
    CREATE INDEX IF NOT EXISTS opt_audit_timestamp_idx ON optimization_audit_logs (timestamp);

    CREATE TABLE IF NOT EXISTS attribution_records (
      id TEXT PRIMARY KEY,
      action_id TEXT,
      content_id TEXT,
      conversion_event TEXT NOT NULL,
      attribution_type TEXT NOT NULL,
      evidence_strength TEXT NOT NULL,
      attribution_model TEXT NOT NULL,
      supporting_observation_ids TEXT NOT NULL,
      conversion_timestamp TEXT NOT NULL,
      metadata TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS attr_records_action_id_idx ON attribution_records (action_id);
    CREATE INDEX IF NOT EXISTS attr_records_content_id_idx ON attribution_records (content_id);
    CREATE INDEX IF NOT EXISTS attr_records_conversion_timestamp_idx ON attribution_records (conversion_timestamp);

    CREATE TABLE IF NOT EXISTS telemetry_observation_schedules (
      id TEXT PRIMARY KEY,
      cycle_id TEXT REFERENCES marketing_cycles(id) ON DELETE SET NULL,
      action_id TEXT NOT NULL,
      outbox_event_id TEXT NOT NULL REFERENCES instaflow_outbox_events(id) ON DELETE RESTRICT,
      channel TEXT NOT NULL,
      checkpoint_window TEXT NOT NULL,
      window_start TEXT NOT NULL,
      window_end TEXT NOT NULL,
      due_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'SCHEDULED',
      lease_owner TEXT,
      lease_expires_at TEXT,
      lease_generation INTEGER NOT NULL DEFAULT 0,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      last_attempt_at TEXT,
      next_attempt_at TEXT,
      observation_ids TEXT,
      error_log TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS obs_sched_status_due_idx ON telemetry_observation_schedules (status, due_at);
    CREATE INDEX IF NOT EXISTS obs_sched_cycle_action_idx ON telemetry_observation_schedules (cycle_id, action_id);
    CREATE UNIQUE INDEX IF NOT EXISTS obs_sched_action_window_uniq_idx ON telemetry_observation_schedules (action_id, checkpoint_window);
  `);

  const initBaselineIndex = sqlite.transaction(() => {
    const duplicates = sqlite
      .prepare(
        `SELECT channel, cohort_key, COUNT(*) as count, GROUP_CONCAT(id) as ids
         FROM baseline_benchmarks
         GROUP BY channel, cohort_key
         HAVING count > 1`
      )
      .all() as Array<{ channel: string; cohort_key: string; count: number; ids: string }>;

    if (duplicates.length > 0) {
      throw new DuplicateBaselineCohortError(duplicates);
    }

    sqlite.exec(`
      DROP INDEX IF EXISTS baselines_channel_cohort_idx;
      CREATE UNIQUE INDEX IF NOT EXISTS baselines_channel_cohort_uniq_idx ON baseline_benchmarks (channel, cohort_key);
    `);
  });

  initBaselineIndex();

  // Idempotent schema evolution: ensure content_drafts has media_asset and media_filename columns + index
  try {
    const draftCols = sqlite.prepare('PRAGMA table_info(content_drafts)').all() as Array<{ name: string }>;
    if (draftCols.length > 0) {
      if (!draftCols.some((col) => col.name === 'media_asset')) {
        sqlite.exec('ALTER TABLE content_drafts ADD COLUMN media_asset TEXT;');
      }
      if (!draftCols.some((col) => col.name === 'media_filename')) {
        sqlite.exec('ALTER TABLE content_drafts ADD COLUMN media_filename TEXT;');
      }

      // Safe idempotent backfill of media_filename from existing media_asset JSON
      try {
        const rows = sqlite
          .prepare('SELECT id, media_asset FROM content_drafts WHERE media_asset IS NOT NULL AND media_filename IS NULL')
          .all() as Array<{ id: string; media_asset: string }>;
        if (rows.length > 0) {
          const updateStmt = sqlite.prepare('UPDATE content_drafts SET media_filename = ? WHERE id = ?');
          for (const r of rows) {
            let fn: string | null = null;
            try {
              const asset = JSON.parse(r.media_asset);
              if (asset && typeof asset === 'object') {
                if (typeof asset.filePath === 'string' && asset.filePath.trim().length > 0) {
                  const match = asset.filePath.trim().match(/[^\\/]+$/);
                  if (match && match[0] && match[0] !== '.' && match[0] !== '/' && match[0] !== '\\') {
                    fn = match[0];
                  }
                }
                if (!fn && typeof asset.localPreviewUrl === 'string' && asset.localPreviewUrl.trim().length > 0) {
                  const clean = asset.localPreviewUrl.trim().split('?')[0]?.split('#')[0] ?? '';
                  const match = clean.match(/[^\\/]+$/);
                  if (match && match[0] && match[0] !== '.' && match[0] !== '/' && match[0] !== '\\') {
                    fn = match[0];
                  }
                }
              }
            } catch {
              // Malformed JSON safely handled with invalid sentinel
            }
            // If valid filename, record it; if unparseable/malformed, record sentinel so it is never repeatedly scanned
            updateStmt.run(fn || '__INVALID_ASSET__', r.id);
          }
        }
      } catch {
        // Ignore backfill query errors
      }
      sqlite.exec('CREATE INDEX IF NOT EXISTS content_drafts_media_filename_idx ON content_drafts (media_filename);');
    }
  } catch {
    // Table may not exist or columns already added
  }

  // Step 57.8: Idempotent transactional schema evolution for instaflow_outbox_events
  const outboxTableInfo = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='instaflow_outbox_events'").get();
  if (outboxTableInfo) {
    const migrateOutbox = sqlite.transaction(() => {
      // Step A: Inspect columns and add idempotency_key inside transaction if missing
      const outboxCols = sqlite.prepare('PRAGMA table_info(instaflow_outbox_events)').all() as Array<{ name: string }>;
      if (!outboxCols.some((col) => col.name === 'idempotency_key')) {
        sqlite.exec('ALTER TABLE instaflow_outbox_events ADD COLUMN idempotency_key TEXT;');
      }
      if (!outboxCols.some((col) => col.name === 'max_retries')) {
        sqlite.exec('ALTER TABLE instaflow_outbox_events ADD COLUMN max_retries INTEGER NOT NULL DEFAULT 5;');
      }
      sqlite.exec('UPDATE instaflow_outbox_events SET max_retries = 5 WHERE max_retries IS NULL;');

      // Step B: Query ALL EXECUTE_MARKETING_ACTION rows (both non-NULL and NULL keys)
      const execRows = sqlite
        .prepare(
          "SELECT id, idempotency_key, payload FROM instaflow_outbox_events WHERE event_type = 'EXECUTE_MARKETING_ACTION'"
        )
        .all() as Array<{ id: string; idempotency_key: string | null; payload: string }>;

      const invalidRows: InvalidOutboxPayloadDiagnostic[] = [];
      const rowsToBackfill: Array<{ id: string; key: string }> = [];

      for (const row of execRows) {
        // B.1 Validate existing database column if non-NULL (strict canonical format without trimming)
        if (row.idempotency_key !== null) {
          if (typeof row.idempotency_key !== 'string' || !/^[a-f0-9]{64}$/.test(row.idempotency_key)) {
            invalidRows.push({
              id: row.id,
              reason: 'INVALID_IDEMPOTENCY_KEY_FORMAT',
              details: 'Database column idempotency_key is non-canonical (must strictly match /^[a-f0-9]{64}$/ without whitespace padding)',
            });
            continue;
          }
        }

        // B.2 Validate payload JSON
        let parsed: any;
        try {
          parsed = JSON.parse(row.payload);
        } catch {
          invalidRows.push({
            id: row.id,
            reason: 'MALFORMED_JSON',
            details: 'Payload string could not be parsed as JSON',
          });
          continue;
        }

        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          invalidRows.push({
            id: row.id,
            reason: 'MISSING_PAYLOAD_OBJECT',
            details: 'Parsed payload is not an object',
          });
          continue;
        }

        const rawPayloadKey = parsed.idempotencyKey;
        if (rawPayloadKey === undefined || rawPayloadKey === null || rawPayloadKey === '') {
          invalidRows.push({
            id: row.id,
            reason: 'MISSING_IDEMPOTENCY_KEY',
            details: 'Property idempotencyKey in payload is missing, null, or empty',
          });
          continue;
        }

        if (typeof rawPayloadKey !== 'string' || !/^[a-f0-9]{64}$/.test(rawPayloadKey)) {
          invalidRows.push({
            id: row.id,
            reason: 'INVALID_IDEMPOTENCY_KEY_FORMAT',
            details: 'Property idempotencyKey in payload is non-canonical (must strictly match /^[a-f0-9]{64}$/ without whitespace padding)',
          });
          continue;
        }

        // B.3 Require exact equality between column and payload if column was already populated
        if (row.idempotency_key !== null) {
          if (row.idempotency_key !== rawPayloadKey) {
            invalidRows.push({
              id: row.id,
              reason: 'IDEMPOTENCY_KEY_MISMATCH',
              details: 'Database column idempotency_key does not exactly match payload.idempotencyKey',
            });
          }
        } else {
          rowsToBackfill.push({ id: row.id, key: rawPayloadKey });
        }
      }

      // Fail-Closed: If any legacy execution payload or key is invalid, fail closed immediately
      if (invalidRows.length > 0) {
        throw new InvalidLegacyOutboxExecutionPayloadError(invalidRows);
      }

      // Step C: Apply validated backfills for previously unpopulated rows
      if (rowsToBackfill.length > 0) {
        const updateStmt = sqlite.prepare('UPDATE instaflow_outbox_events SET idempotency_key = ? WHERE id = ?');
        for (const item of rowsToBackfill) {
          updateStmt.run(item.key, item.id);
        }
      }

      // Step D: Pre-index duplicate check across all populated non-NULL keys for EXECUTE_MARKETING_ACTION
      const duplicates = sqlite
        .prepare(
          `SELECT idempotency_key, COUNT(*) as count, GROUP_CONCAT(id) as ids
           FROM instaflow_outbox_events
           WHERE event_type = 'EXECUTE_MARKETING_ACTION' AND idempotency_key IS NOT NULL
           GROUP BY idempotency_key
           HAVING count > 1`
        )
        .all() as Array<{ idempotency_key: string; count: number; ids: string }>;

      if (duplicates.length > 0) {
        throw new DuplicateOutboxIdempotencyKeyError(duplicates);
      }

      // Step E: Create execution-scoped partial unique index atomically within the transaction
      sqlite.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS outbox_idempotency_key_uniq_idx 
        ON instaflow_outbox_events (idempotency_key) 
        WHERE event_type = 'EXECUTE_MARKETING_ACTION' AND idempotency_key IS NOT NULL;
      `);
    });

    migrateOutbox();
  }

  // Step 70: Idempotent transactional schema evolution & backfills for distributed fencing
  const migrateStep70 = sqlite.transaction(() => {
    // 1. worker_process_leases: lease_epoch
    const leaseTableInfo = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='worker_process_leases'").get();
    if (leaseTableInfo) {
      const leaseCols = sqlite.prepare('PRAGMA table_info(worker_process_leases)').all() as Array<{ name: string }>;
      if (!leaseCols.some((col) => col.name === 'lease_epoch')) {
        sqlite.exec('ALTER TABLE worker_process_leases ADD COLUMN lease_epoch INTEGER NOT NULL DEFAULT 1;');
      }
      sqlite.exec('UPDATE worker_process_leases SET lease_epoch = 1 WHERE lease_epoch IS NULL;');
    }

    // 2. marketing_cycles: stream_epoch
    const cycleTableInfo = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='marketing_cycles'").get();
    if (cycleTableInfo) {
      const cycleCols = sqlite.prepare('PRAGMA table_info(marketing_cycles)').all() as Array<{ name: string }>;
      if (!cycleCols.some((col) => col.name === 'stream_epoch')) {
        sqlite.exec('ALTER TABLE marketing_cycles ADD COLUMN stream_epoch INTEGER NOT NULL DEFAULT 1;');
      }
      sqlite.exec('UPDATE marketing_cycles SET stream_epoch = 1 WHERE stream_epoch IS NULL;');
    }

    // 3. marketing_cycle_locks: owner_instance_id, owner_process_epoch, lock_epoch, is_held
    const lockTableInfo = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='marketing_cycle_locks'").get();
    if (lockTableInfo) {
      const lockCols = sqlite.prepare('PRAGMA table_info(marketing_cycle_locks)').all() as Array<{ name: string }>;
      if (!lockCols.some((col) => col.name === 'owner_instance_id')) {
        sqlite.exec("ALTER TABLE marketing_cycle_locks ADD COLUMN owner_instance_id TEXT NOT NULL DEFAULT '';");
      }
      if (!lockCols.some((col) => col.name === 'owner_process_epoch')) {
        sqlite.exec('ALTER TABLE marketing_cycle_locks ADD COLUMN owner_process_epoch INTEGER NOT NULL DEFAULT 1;');
      }
      if (!lockCols.some((col) => col.name === 'lock_epoch')) {
        sqlite.exec('ALTER TABLE marketing_cycle_locks ADD COLUMN lock_epoch INTEGER NOT NULL DEFAULT 1;');
      }
      if (!lockCols.some((col) => col.name === 'is_held')) {
        sqlite.exec('ALTER TABLE marketing_cycle_locks ADD COLUMN is_held INTEGER NOT NULL DEFAULT 0;');
      }

      // Safe Backfill:
      // Legacy locks without verifiable owner identity must be unheld (is_held = 0, owner_instance_id = '')
      // Generation defaults lock_epoch = 1, owner_process_epoch = 1
      sqlite.exec(`
        UPDATE marketing_cycle_locks
        SET owner_instance_id = COALESCE(owner_instance_id, ''),
            owner_process_epoch = COALESCE(owner_process_epoch, 1),
            lock_epoch = COALESCE(lock_epoch, 1),
            is_held = CASE
              WHEN owner_instance_id IS NULL OR owner_instance_id = '' THEN 0
              ELSE COALESCE(is_held, 0)
            END;
      `);

      sqlite.exec('CREATE INDEX IF NOT EXISTS marketing_cycle_locks_held_exp_idx ON marketing_cycle_locks (is_held, expires_at);');
    }
  });

  migrateStep70();
  migrateStep70Unit5(sqlite);
  migrateHermesUnit2BrandMemory(sqlite);
  migrateStep72KnowledgeVault(sqlite);
  migrateSocialIntegrations(sqlite);
  migrateSocialIntegrationsPhase4(sqlite);
}

/**
 * Step 5D Phase 4: Idempotent transactional additive schema evolution for durable revocation retries,
 * backoff scheduling, actor attribution, and quarantine diagnostics.
 * Preserves Phase 1 migrateSocialIntegrations() completely untouched.
 */
export function migrateSocialIntegrationsPhase4(sqlite: Database.Database): void {
  const migrateTx = sqlite.transaction(() => {
    const credTableInfo = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='oauth_credentials'")
      .get();

    if (!credTableInfo) {
      return;
    }

    const credCols = sqlite
      .prepare('PRAGMA table_info(oauth_credentials)')
      .all() as Array<{ name: string }>;

    if (!credCols.some((col) => col.name === 'revocation_attempts')) {
      sqlite.exec(
        'ALTER TABLE oauth_credentials ADD COLUMN revocation_attempts INTEGER NOT NULL DEFAULT 0;'
      );
    }
    if (!credCols.some((col) => col.name === 'revocation_next_attempt_at')) {
      sqlite.exec('ALTER TABLE oauth_credentials ADD COLUMN revocation_next_attempt_at TEXT;');
    }
    if (!credCols.some((col) => col.name === 'revocation_requested_at')) {
      sqlite.exec('ALTER TABLE oauth_credentials ADD COLUMN revocation_requested_at TEXT;');
    }
    if (!credCols.some((col) => col.name === 'revocation_requested_by')) {
      sqlite.exec('ALTER TABLE oauth_credentials ADD COLUMN revocation_requested_by TEXT;');
    }
    if (!credCols.some((col) => col.name === 'quarantined_at')) {
      sqlite.exec('ALTER TABLE oauth_credentials ADD COLUMN quarantined_at TEXT;');
    }
    if (!credCols.some((col) => col.name === 'quarantine_reason')) {
      sqlite.exec('ALTER TABLE oauth_credentials ADD COLUMN quarantine_reason TEXT;');
    }

    // Safe idempotent legacy backfill
    sqlite.exec(`
      UPDATE oauth_credentials
      SET revocation_attempts = COALESCE(revocation_attempts, 0)
      WHERE revocation_attempts IS NULL;
    `);

    sqlite.exec(`
      CREATE INDEX IF NOT EXISTS oauth_credentials_revocation_due_idx
        ON oauth_credentials(status, revocation_next_attempt_at);
    `);
  });

  migrateTx.immediate();
}

/**
 * Step 70 Unit 5.1: Idempotent transactional schema evolution & migration for outbox claim fencing & quarantine.
 */
export function migrateStep70Unit5(sqlite: Database.Database): void {
  const migrateTx = sqlite.transaction(() => {
    // 1. instaflow_outbox_events column additions & index creation
    const outboxTableInfo = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='instaflow_outbox_events'")
      .get();

    if (outboxTableInfo) {
      const outboxCols = sqlite
        .prepare('PRAGMA table_info(instaflow_outbox_events)')
        .all() as Array<{ name: string }>;

      if (!outboxCols.some((col) => col.name === 'claim_token')) {
        sqlite.exec('ALTER TABLE instaflow_outbox_events ADD COLUMN claim_token TEXT;');
      }
      if (!outboxCols.some((col) => col.name === 'claim_epoch')) {
        sqlite.exec('ALTER TABLE instaflow_outbox_events ADD COLUMN claim_epoch INTEGER NOT NULL DEFAULT 0;');
      }
      if (!outboxCols.some((col) => col.name === 'owner_instance_id')) {
        sqlite.exec("ALTER TABLE instaflow_outbox_events ADD COLUMN owner_instance_id TEXT NOT NULL DEFAULT '';");
      }
      if (!outboxCols.some((col) => col.name === 'lease_expires_at')) {
        sqlite.exec('ALTER TABLE instaflow_outbox_events ADD COLUMN lease_expires_at TEXT;');
      }
      if (!outboxCols.some((col) => col.name === 'quarantined_at')) {
        sqlite.exec('ALTER TABLE instaflow_outbox_events ADD COLUMN quarantined_at TEXT;');
      }
      if (!outboxCols.some((col) => col.name === 'quarantine_reason')) {
        sqlite.exec('ALTER TABLE instaflow_outbox_events ADD COLUMN quarantine_reason TEXT;');
      }

      // Safe Backfills:
      // Ensure defaults on any existing rows without modifying active claim state
      sqlite.exec(`
        UPDATE instaflow_outbox_events
        SET claim_epoch = COALESCE(claim_epoch, 0),
            owner_instance_id = COALESCE(owner_instance_id, '')
        WHERE claim_epoch IS NULL OR owner_instance_id IS NULL;
      `);

      // Approved legacy ambiguity migration:
      // ONLY rows with status = 'DEAD_LETTER' AND dispatchState IS NOT NULL AND error_log LIKE 'AMBIGUOUS\_%' ESCAPE '\'
      // are transitioned to 'QUARANTINED'.
      // Ambiguity is NEVER inferred from dispatchState alone.
      sqlite.exec(`
        UPDATE instaflow_outbox_events
        SET status = 'QUARANTINED',
            quarantined_at = COALESCE(quarantined_at, updated_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            quarantine_reason = COALESCE(quarantine_reason, 'LEGACY_AMBIGUOUS_DISPATCH_MIGRATION')
        WHERE status = 'DEAD_LETTER'
          AND json_extract(payload, '$.dispatchState') IS NOT NULL
          AND error_log LIKE 'AMBIGUOUS\\_%' ESCAPE '\\';
      `);

      // Idempotent index creation
      sqlite.exec(`
        CREATE INDEX IF NOT EXISTS outbox_claim_fence_idx 
          ON instaflow_outbox_events (id, claim_token, claim_epoch);
        CREATE INDEX IF NOT EXISTS outbox_lease_exp_idx 
          ON instaflow_outbox_events (lease_expires_at);
        CREATE INDEX IF NOT EXISTS outbox_quarantine_idx 
          ON instaflow_outbox_events (quarantined_at);
      `);
    }

    // 2. outbox_orphaned_receipts table creation, indexes & append-only triggers
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS outbox_orphaned_receipts (
        id TEXT PRIMARY KEY,
        outbox_event_id TEXT NOT NULL REFERENCES instaflow_outbox_events(id) ON DELETE RESTRICT,
        claim_token TEXT NOT NULL,
        claim_epoch INTEGER NOT NULL,
        worker_id TEXT NOT NULL,
        process_instance_id TEXT NOT NULL,
        external_reference_id TEXT NOT NULL,
        correlation_id TEXT NOT NULL,
        receipt_payload TEXT NOT NULL,
        detected_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS outbox_orphaned_event_idx 
        ON outbox_orphaned_receipts (outbox_event_id);

      CREATE TRIGGER IF NOT EXISTS outbox_orphaned_receipts_no_update
      BEFORE UPDATE ON outbox_orphaned_receipts
      BEGIN
        SELECT RAISE(ABORT, 'outbox_orphaned_receipts is append-only: updates are prohibited');
      END;

      CREATE TRIGGER IF NOT EXISTS outbox_orphaned_receipts_no_delete
      BEFORE DELETE ON outbox_orphaned_receipts
      BEGIN
        SELECT RAISE(ABORT, 'outbox_orphaned_receipts is append-only: deletes are prohibited');
      END;
    `);

    // 3. outbox_quarantine_reconciliations table creation, indexes & append-only triggers
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS outbox_quarantine_reconciliations (
        id TEXT PRIMARY KEY,
        outbox_event_id TEXT NOT NULL REFERENCES instaflow_outbox_events(id) ON DELETE RESTRICT,
        resolution_type TEXT NOT NULL,
        operator_id TEXT NOT NULL,
        verification_method TEXT NOT NULL,
        verification_reference TEXT NOT NULL,
        verification_evidence TEXT NOT NULL,
        verification_hash TEXT NOT NULL,
        original_dispatch_correlation_id TEXT NOT NULL,
        original_idempotency_key TEXT NOT NULL,
        notes TEXT NOT NULL,
        reconciled_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS outbox_reconciliation_event_idx 
        ON outbox_quarantine_reconciliations (outbox_event_id);

      CREATE TRIGGER IF NOT EXISTS outbox_quarantine_reconciliations_no_update
      BEFORE UPDATE ON outbox_quarantine_reconciliations
      BEGIN
        SELECT RAISE(ABORT, 'outbox_quarantine_reconciliations is append-only: updates are prohibited');
      END;

      CREATE TRIGGER IF NOT EXISTS outbox_quarantine_reconciliations_no_delete
      BEFORE DELETE ON outbox_quarantine_reconciliations
      BEGIN
        SELECT RAISE(ABORT, 'outbox_quarantine_reconciliations is append-only: deletes are prohibited');
      END;
    `);
  });

  migrateTx();
}

/**
 * Hermes Unit 2: Idempotent transactional migration and seeding for Brand Profiles & Audience Personas.
 */
export function migrateHermesUnit2BrandMemory(sqlite: Database.Database): void {
  const migrateTx = sqlite.transaction(() => {
    // 1. Table: brand_profiles
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS brand_profiles (
        id TEXT PRIMARY KEY,
        brand_name TEXT NOT NULL,
        primary_value_prop TEXT NOT NULL,
        tone TEXT NOT NULL DEFAULT 'EMPOWERING_PRACTICAL',
        target_reading_grade_level INTEGER NOT NULL DEFAULT 7,
        style_guidelines TEXT NOT NULL,
        forbidden_words TEXT NOT NULL,
        is_default INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS brand_profiles_default_uniq_idx
      ON brand_profiles (is_default)
      WHERE is_default = 1;

      CREATE TABLE IF NOT EXISTS audience_personas (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL REFERENCES brand_profiles(id) ON DELETE CASCADE,
        audience_key TEXT NOT NULL,
        persona_name TEXT NOT NULL,
        pain_points TEXT NOT NULL,
        primary_goals TEXT NOT NULL,
        tone_preference TEXT NOT NULL DEFAULT 'EMPOWERING_PRACTICAL',
        common_objections TEXT NOT NULL,
        exclusions TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS audience_personas_brand_audience_uniq_idx
      ON audience_personas (brand_id, audience_key);

      CREATE INDEX IF NOT EXISTS audience_personas_brand_idx
      ON audience_personas (brand_id);
    `);

    // 2. Idempotent Seeding: Default Brand Profile
    const existingDefault = sqlite
      .prepare('SELECT id FROM brand_profiles WHERE is_default = 1 LIMIT 1')
      .get() as { id: string } | undefined;

    if (!existingDefault) {
      const p = STATIC_INSTAFLOW_BRAND_PROFILE;
      const insertBrandStmt = sqlite.prepare(`
        INSERT INTO brand_profiles (
          id, brand_name, primary_value_prop, tone, target_reading_grade_level,
          style_guidelines, forbidden_words, is_default, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET is_default = 1
      `);
      insertBrandStmt.run(
        p.id,
        p.brandName,
        p.primaryValueProp,
        p.tone,
        p.targetReadingGradeLevel,
        JSON.stringify(p.styleGuidelines),
        JSON.stringify(p.forbiddenWords),
        p.createdAt || new Date().toISOString(),
        p.updatedAt || new Date().toISOString()
      );
    }

    // 3. Idempotent / Partial-Seed Recovery: Audience Personas
    const defaultBrandId = existingDefault ? existingDefault.id : STATIC_INSTAFLOW_BRAND_PROFILE.id;
    const insertPersonaStmt = sqlite.prepare(`
      INSERT INTO audience_personas (
        id, brand_id, audience_key, persona_name, pain_points,
        primary_goals, tone_preference, common_objections, exclusions,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(brand_id, audience_key) DO NOTHING
    `);

    for (const persona of DEFAULT_INSTAFLOW_PERSONAS) {
      insertPersonaStmt.run(
        persona.id,
        defaultBrandId,
        persona.audienceKey,
        persona.personaName,
        JSON.stringify(persona.painPoints),
        JSON.stringify(persona.primaryGoals),
        persona.tonePreference,
        JSON.stringify(persona.commonObjections),
        JSON.stringify(persona.exclusions),
        persona.createdAt || new Date().toISOString(),
        persona.updatedAt || new Date().toISOString()
      );
    }
  });

  migrateTx.immediate();
}


