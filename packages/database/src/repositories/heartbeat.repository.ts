import { eq, desc, and, gte, lt, ne, or } from 'drizzle-orm';
import type {
  WorkerHeartbeat,
  WorkerStatus,
  WorkerType,
} from '@infloura/schemas';
import type {
  IWorkerHeartbeatRepository,
} from '../interfaces/schedule.interface.js';
import type { InflouraDatabase } from '../client.js';
import * as schema from '../schema/index.js';

export class SqliteWorkerHeartbeatRepository implements IWorkerHeartbeatRepository {
  constructor(private readonly db: InflouraDatabase) {}

  public async upsertHeartbeat(heartbeat: WorkerHeartbeat): Promise<WorkerHeartbeat> {
    const record: typeof schema.workerHeartbeats.$inferInsert = {
      workerId: heartbeat.workerId,
      workerType: heartbeat.workerType,
      hostname: heartbeat.hostname,
      pid: heartbeat.pid,
      status: heartbeat.status,
      startedAt: heartbeat.startedAt,
      lastHeartbeatAt: heartbeat.lastHeartbeatAt,
      activeCycleIds: heartbeat.activeCycleIds,
      activeJobsCount: heartbeat.activeJobsCount,
      concurrencyLimit: heartbeat.concurrencyLimit,
      metadata: heartbeat.metadata,
    };

    await this.db
      .insert(schema.workerHeartbeats)
      .values(record)
      .onConflictDoUpdate({
        target: schema.workerHeartbeats.workerId,
        set: {
          status: record.status,
          lastHeartbeatAt: record.lastHeartbeatAt,
          activeCycleIds: record.activeCycleIds,
          activeJobsCount: record.activeJobsCount,
          concurrencyLimit: record.concurrencyLimit,
          metadata: record.metadata,
        },
      });

    return heartbeat;
  }

  public async getHeartbeat(workerId: string): Promise<WorkerHeartbeat | null> {
    const [row] = await this.db
      .select()
      .from(schema.workerHeartbeats)
      .where(eq(schema.workerHeartbeats.workerId, workerId));

    return row ? this.mapToDomain(row) : null;
  }

  public async listHeartbeats(options?: {
    workerType?: string | undefined;
    status?: WorkerStatus | undefined;
    activeAfter?: string | undefined;
  }): Promise<WorkerHeartbeat[]> {
    const conditions = [];

    if (options?.workerType) {
      conditions.push(eq(schema.workerHeartbeats.workerType, options.workerType as WorkerType));
    }
    if (options?.status) {
      conditions.push(eq(schema.workerHeartbeats.status, options.status));
    }
    if (options?.activeAfter) {
      conditions.push(gte(schema.workerHeartbeats.lastHeartbeatAt, options.activeAfter));
    }

    let query = this.db
      .select()
      .from(schema.workerHeartbeats)
      .orderBy(desc(schema.workerHeartbeats.lastHeartbeatAt));

    if (conditions.length > 0) {
      query = query.where(and(...conditions)) as typeof query;
    }

    const rows = await query;
    return rows.map((r) => this.mapToDomain(r));
  }

  public async updateStatus(workerId: string, status: WorkerStatus): Promise<boolean> {
    const res = await this.db
      .update(schema.workerHeartbeats)
      .set({ status })
      .where(eq(schema.workerHeartbeats.workerId, workerId));

    return (res as any)?.changes > 0;
  }

  public async reapDeadWorkers(cutoffIso: string): Promise<number> {
    const res = await this.db
      .update(schema.workerHeartbeats)
      .set({ status: 'DEAD' })
      .where(
        and(
          eq(schema.workerHeartbeats.status, 'ONLINE'),
          lt(schema.workerHeartbeats.lastHeartbeatAt, cutoffIso)
        )
      );

    return (res as any)?.changes || 0;
  }

  public async pruneStaleHeartbeats(cutoffIso: string, excludeWorkerId?: string): Promise<number> {
    const filter = or(
      lt(schema.workerHeartbeats.lastHeartbeatAt, cutoffIso),
      eq(schema.workerHeartbeats.status, 'SHUTTING_DOWN'),
      eq(schema.workerHeartbeats.status, 'DEAD')
    );
    const conditions = [filter];
    if (excludeWorkerId) {
      conditions.push(ne(schema.workerHeartbeats.workerId, excludeWorkerId));
    }
    const res = await this.db
      .delete(schema.workerHeartbeats)
      .where(and(...conditions));

    return (res as any)?.changes || 0;
  }

  private mapToDomain(row: typeof schema.workerHeartbeats.$inferSelect): WorkerHeartbeat {
    return {
      workerId: row.workerId,
      workerType: row.workerType,
      hostname: row.hostname,
      pid: row.pid,
      status: row.status,
      startedAt: row.startedAt,
      lastHeartbeatAt: row.lastHeartbeatAt,
      activeCycleIds: (row.activeCycleIds as string[]) || [],
      activeJobsCount: row.activeJobsCount,
      concurrencyLimit: row.concurrencyLimit,
      metadata: (row.metadata as Record<string, unknown>) || {},
    };
  }
}
