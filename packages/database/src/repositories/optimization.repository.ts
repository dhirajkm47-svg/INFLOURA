import crypto from 'node:crypto';
import { eq, and, desc, max, sql } from 'drizzle-orm';
import type {
  OptimizationProposal,
  OptimizationPolicyVersion,
  OptimizationAuditEntry,
  OptimizationTargetType,
  ProposalStatus,
  PolicyStatus,
  ProposalConfidence,
  ProposalRiskLevel,
  PolicyScope,
  CreateOptimizationProposalInput,
  CreatePolicyVersionInput,
} from '@infloura/schemas';
import type {
  IOptimizationRepository,
  ProposalFilterOptions,
  CreateOptimizationAuditInput,
} from '../interfaces/optimization.interface.js';
import type { InflouraDatabase } from '../client.js';
import * as schema from '../schema/index.js';

export class SqliteOptimizationRepository implements IOptimizationRepository {
  constructor(private readonly db: InflouraDatabase) {}

  // ---------------------------------------------------------------------------
  // Proposals
  // ---------------------------------------------------------------------------

  async createProposal(
    input: CreateOptimizationProposalInput & { id?: string }
  ): Promise<OptimizationProposal> {
    const id = input.id || `prop_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const newRecord: schema.InsertOptimizationProposalRow = {
      id,
      targetType: input.targetType,
      targetScope: input.targetScope,
      currentConfiguration: input.currentConfiguration,
      proposedConfiguration: input.proposedConfiguration,
      supportingLearningIds: input.supportingLearningIds,
      supportingEvaluationIds: input.supportingEvaluationIds,
      evidenceSummary: input.evidenceSummary,
      rationale: input.rationale,
      expectedImpact: input.expectedImpact,
      confidence: input.confidence,
      riskLevel: input.riskLevel,
      status: 'DRAFT',
      approvalRequestId: null,
      rollbackConfiguration: input.rollbackConfiguration,
      expiresAt: input.expiresAt ?? null,
      createdAt: now,
      updatedAt: now,
    };

    await this.db.insert(schema.optimizationProposals).values(newRecord);

    return this.mapProposalToDomain(newRecord);
  }

  async getProposalById(id: string): Promise<OptimizationProposal | null> {
    const [row] = await this.db
      .select()
      .from(schema.optimizationProposals)
      .where(eq(schema.optimizationProposals.id, id));

    return row ? this.mapProposalToDomain(row) : null;
  }

  async listProposals(filter?: ProposalFilterOptions): Promise<OptimizationProposal[]> {
    const conditions = [];

    if (filter?.targetType) {
      conditions.push(eq(schema.optimizationProposals.targetType, filter.targetType));
    }
    if (filter?.status) {
      conditions.push(eq(schema.optimizationProposals.status, filter.status));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    let query = this.db
      .select()
      .from(schema.optimizationProposals)
      .where(whereClause)
      .orderBy(desc(schema.optimizationProposals.createdAt));

    if (filter?.limit) {
      query = query.limit(filter.limit) as any;
    }
    if (filter?.offset) {
      query = query.offset(filter.offset) as any;
    }

    const rows = await query;
    return rows.map((r) => this.mapProposalToDomain(r));
  }

  async updateProposalStatus(
    id: string,
    status: ProposalStatus,
    details?: { approvalRequestId?: string }
  ): Promise<OptimizationProposal | null> {
    const existing = await this.getProposalById(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    const valuesToUpdate: Partial<schema.InsertOptimizationProposalRow> = {
      status,
      updatedAt: now,
    };

    if (details?.approvalRequestId !== undefined) {
      valuesToUpdate.approvalRequestId = details.approvalRequestId;
    }

    await this.db
      .update(schema.optimizationProposals)
      .set(valuesToUpdate)
      .where(eq(schema.optimizationProposals.id, id));

    return this.getProposalById(id);
  }

  // ---------------------------------------------------------------------------
  // Policy Versions
  // ---------------------------------------------------------------------------

  async createPolicyVersion(
    input: CreatePolicyVersionInput & { id?: string; versionNumber?: number }
  ): Promise<OptimizationPolicyVersion> {
    const id = input.id || `pol_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const maxAttempts = 5;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const sp = `sp_pol_${crypto.randomUUID().replace(/-/g, '')}`;
      this.db.run(sql.raw(`SAVEPOINT ${sp}`));

      try {
        let versionNumber = input.versionNumber;
        if (versionNumber === undefined) {
          const [maxRow] = await this.db
            .select({ maxVer: max(schema.optimizationPolicyVersions.versionNumber) })
            .from(schema.optimizationPolicyVersions)
            .where(eq(schema.optimizationPolicyVersions.targetType, input.targetType));

          versionNumber = (Number(maxRow?.maxVer) || 0) + 1;
        }

        const newRecord: schema.InsertOptimizationPolicyVersionRow = {
          id,
          versionNumber,
          targetType: input.targetType,
          scope: input.scope,
          configuration: input.configuration,
          configurationHash: input.configurationHash,
          status: 'ACTIVE',
          proposalId: input.proposalId ?? null,
          parentVersionId: input.parentVersionId ?? null,
          activatedBy: input.activatedBy,
          activatedAt: now,
          createdAt: now,
        };

        await this.db.insert(schema.optimizationPolicyVersions).values(newRecord);
        this.db.run(sql.raw(`RELEASE SAVEPOINT ${sp}`));

        return this.mapPolicyToDomain(newRecord);
      } catch (err: any) {
        try {
          this.db.run(sql.raw(`ROLLBACK TO SAVEPOINT ${sp}`));
        } catch {
          // Ignore rollback failure if transaction state was invalidated
        }
        try {
          this.db.run(sql.raw(`RELEASE SAVEPOINT ${sp}`));
        } catch {
          // Ignore release failure
        }

        const isBusyError =
          err?.code === 'SQLITE_BUSY' ||
          err?.code === 'SQLITE_BUSY_SNAPSHOT' ||
          err?.message?.includes('database is locked') ||
          err?.message?.includes('database table is locked');

        const isUniqueConstraint =
          input.versionNumber === undefined &&
          (err?.message?.includes('UNIQUE constraint failed') ||
            err?.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
            err?.code === 'SQLITE_CONSTRAINT');

        const isRetryable = isBusyError || isUniqueConstraint;

        if (isRetryable && attempt < maxAttempts) {
          const baseDelayMs = 25;
          const jitter = Math.random() * 40;
          const delayMs = baseDelayMs * Math.pow(2, attempt - 1) + jitter;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }

        throw err;
      }
    }

    throw new Error('Failed to allocate unique policy version number after maximum retry attempts');
  }

  async getPolicyById(id: string): Promise<OptimizationPolicyVersion | null> {
    const [row] = await this.db
      .select()
      .from(schema.optimizationPolicyVersions)
      .where(eq(schema.optimizationPolicyVersions.id, id));

    return row ? this.mapPolicyToDomain(row) : null;
  }

  async listPolicyVersions(targetType?: OptimizationTargetType): Promise<OptimizationPolicyVersion[]> {
    const whereClause = targetType
      ? eq(schema.optimizationPolicyVersions.targetType, targetType)
      : undefined;

    const rows = await this.db
      .select()
      .from(schema.optimizationPolicyVersions)
      .where(whereClause)
      .orderBy(desc(schema.optimizationPolicyVersions.versionNumber));

    return rows.map((r) => this.mapPolicyToDomain(r));
  }

  async getActivePolicies(targetType: OptimizationTargetType): Promise<OptimizationPolicyVersion[]> {
    const rows = await this.db
      .select()
      .from(schema.optimizationPolicyVersions)
      .where(
        and(
          eq(schema.optimizationPolicyVersions.targetType, targetType),
          eq(schema.optimizationPolicyVersions.status, 'ACTIVE')
        )
      )
      .orderBy(desc(schema.optimizationPolicyVersions.versionNumber));

    const nowMs = Date.now();
    return rows
      .map((r) => this.mapPolicyToDomain(r))
      .filter((p) => {
        if (p.scope.validUntil && new Date(p.scope.validUntil).getTime() < nowMs) return false;
        return true;
      });
  }

  async updatePolicyStatus(id: string, status: PolicyStatus): Promise<OptimizationPolicyVersion | null> {
    const existing = await this.getPolicyById(id);
    if (!existing) return null;

    await this.db
      .update(schema.optimizationPolicyVersions)
      .set({ status })
      .where(eq(schema.optimizationPolicyVersions.id, id));

    return this.getPolicyById(id);
  }

  // ---------------------------------------------------------------------------
  // Audit Logs
  // ---------------------------------------------------------------------------

  async recordAuditEntry(
    entry: CreateOptimizationAuditInput & { id?: string }
  ): Promise<OptimizationAuditEntry> {
    const id = entry.id || `audit_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    const newRecord: schema.InsertOptimizationAuditLogRow = {
      id,
      policyId: entry.policyId ?? null,
      proposalId: entry.proposalId ?? null,
      actionType: entry.actionType,
      actorType: entry.actorType,
      actorId: entry.actorId,
      details: entry.details || {},
      timestamp: now,
    };

    await this.db.insert(schema.optimizationAuditLogs).values(newRecord);

    return this.mapAuditToDomain(newRecord);
  }

  async listAuditEntries(proposalId?: string, policyId?: string): Promise<OptimizationAuditEntry[]> {
    const conditions = [];

    if (proposalId) {
      conditions.push(eq(schema.optimizationAuditLogs.proposalId, proposalId));
    }
    if (policyId) {
      conditions.push(eq(schema.optimizationAuditLogs.policyId, policyId));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const rows = await this.db
      .select()
      .from(schema.optimizationAuditLogs)
      .where(whereClause)
      .orderBy(desc(schema.optimizationAuditLogs.timestamp));

    return rows.map((r) => this.mapAuditToDomain(r));
  }

  // ---------------------------------------------------------------------------
  // Domain Mappers
  // ---------------------------------------------------------------------------

  private mapProposalToDomain(
    row: schema.OptimizationProposalRow | schema.InsertOptimizationProposalRow
  ): OptimizationProposal {
    return {
      id: row.id,
      targetType: row.targetType as OptimizationTargetType,
      targetScope:
        typeof row.targetScope === 'string'
          ? JSON.parse(row.targetScope)
          : (row.targetScope as PolicyScope),
      currentConfiguration:
        typeof row.currentConfiguration === 'string'
          ? JSON.parse(row.currentConfiguration)
          : (row.currentConfiguration as Record<string, unknown>),
      proposedConfiguration:
        typeof row.proposedConfiguration === 'string'
          ? JSON.parse(row.proposedConfiguration)
          : (row.proposedConfiguration as Record<string, unknown>),
      supportingLearningIds:
        typeof row.supportingLearningIds === 'string'
          ? JSON.parse(row.supportingLearningIds)
          : (row.supportingLearningIds as string[]),
      supportingEvaluationIds:
        typeof row.supportingEvaluationIds === 'string'
          ? JSON.parse(row.supportingEvaluationIds)
          : (row.supportingEvaluationIds as string[]),
      evidenceSummary: row.evidenceSummary,
      rationale: row.rationale,
      expectedImpact: row.expectedImpact,
      confidence: row.confidence as ProposalConfidence,
      riskLevel: row.riskLevel as ProposalRiskLevel,
      status: row.status as ProposalStatus,
      approvalRequestId: row.approvalRequestId || undefined,
      rollbackConfiguration:
        typeof row.rollbackConfiguration === 'string'
          ? JSON.parse(row.rollbackConfiguration)
          : (row.rollbackConfiguration as Record<string, unknown>),
      expiresAt: row.expiresAt || undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private mapPolicyToDomain(
    row: schema.OptimizationPolicyVersionRow | schema.InsertOptimizationPolicyVersionRow
  ): OptimizationPolicyVersion {
    return {
      id: row.id,
      versionNumber: row.versionNumber,
      targetType: row.targetType as OptimizationTargetType,
      scope:
        typeof row.scope === 'string'
          ? JSON.parse(row.scope)
          : (row.scope as PolicyScope),
      configuration:
        typeof row.configuration === 'string'
          ? JSON.parse(row.configuration)
          : (row.configuration as Record<string, unknown>),
      configurationHash: row.configurationHash,
      status: row.status as PolicyStatus,
      proposalId: row.proposalId || undefined,
      parentVersionId: row.parentVersionId || undefined,
      activatedBy: row.activatedBy,
      activatedAt: row.activatedAt,
      createdAt: row.createdAt,
    };
  }

  private mapAuditToDomain(
    row: schema.OptimizationAuditLogRow | schema.InsertOptimizationAuditLogRow
  ): OptimizationAuditEntry {
    return {
      id: row.id,
      policyId: row.policyId || undefined,
      proposalId: row.proposalId || undefined,
      actionType: row.actionType as OptimizationAuditEntry['actionType'],
      actorType: row.actorType as 'HUMAN_OPERATOR' | 'AGENT' | 'SYSTEM',
      actorId: row.actorId,
      details:
        typeof row.details === 'string'
          ? JSON.parse(row.details)
          : ((row.details as Record<string, unknown>) || {}),
      timestamp: row.timestamp,
    };
  }
}
