import os from 'node:os';
import type { WorkerHeartbeat, WorkerStatus } from '@infloura/schemas';
import type { IWorkerHeartbeatRepository } from '@infloura/database';
import type { ComponentHealthCheck, IHeartbeatService, WorkerOptions } from './types.js';

export class WorkerHeartbeatService implements IHeartbeatService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  public readonly workerId: string;
  public readonly hostname: string;
  public readonly pid: number;
  public readonly concurrencyLimit: number;
  private startedAt: string;
  private startedAtMs: number;
  private readonly heartbeatIntervalMs: number;
  private activeCycleIds: string[] = [];
  private componentChecks = new Map<string, ComponentHealthCheck>();

  constructor(
    private readonly heartbeatRepo: IWorkerHeartbeatRepository,
    options?: WorkerOptions
  ) {
    this.workerId = options?.workerId ?? `worker_${os.hostname()}_${process.pid}_${Math.random().toString(36).substring(2, 6)}`;
    this.hostname = options?.hostname ?? os.hostname();
    this.pid = process.pid;
    this.concurrencyLimit = options?.concurrencyLimit ?? 2;
    this.heartbeatIntervalMs = options?.heartbeatIntervalMs ?? 30_000; // 30 seconds
    this.startedAt = new Date().toISOString();
    this.startedAtMs = Date.now();
  }

  public registerComponent(name: string, check: ComponentHealthCheck): void {
    this.componentChecks.set(name, check);
  }

  public getComponentHealth(): {
    healthy: boolean;
    components: Record<string, { healthy: boolean; lastActivityAt?: string | null }>;
  } {
    let allHealthy = true;
    const components: Record<string, { healthy: boolean; lastActivityAt?: string | null }> = {};
    for (const [name, check] of this.componentChecks.entries()) {
      const isHealthy = check.isHealthy();
      if (!isHealthy) {
        allHealthy = false;
      }
      components[name] = {
        healthy: isHealthy,
        lastActivityAt: check.getLastActivityAt ? check.getLastActivityAt() : null,
      };
    }
    return { healthy: allHealthy, components };
  }

  public getStartedAtMs(): number {
    return this.startedAtMs;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public setActiveCycleIds(ids: string[]): void {
    this.activeCycleIds = [...ids];
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.startedAt = new Date().toISOString();
    this.startedAtMs = Date.now();

    // Clean up or reap stale historical records on startup
    void this.pruneStaleHeartbeats(0).catch(() => {});

    // Emit immediate initial heartbeat
    void this.emitHeartbeat(this.activeCycleIds, 'ONLINE');

    this.timer = setInterval(() => {
      void this.emitHeartbeat(this.activeCycleIds, 'ONLINE').catch(() => {
        // Safe heartbeat error absorption
      });
    }, this.heartbeatIntervalMs);
  }

  public async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    try {
      await this.emitHeartbeat(this.activeCycleIds, 'SHUTTING_DOWN');
    } catch {
      // Ignore cleanup error on shutdown
    }
  }

  public async emitHeartbeat(activeCycleIds: string[], status: WorkerStatus = 'ONLINE'): Promise<WorkerHeartbeat> {
    this.activeCycleIds = activeCycleIds;
    const now = new Date().toISOString();

    const componentHealth = this.getComponentHealth();
    // If status requested is ONLINE, but any registered component is stalled/failing, transition status to DEAD
    const finalStatus: WorkerStatus = status === 'ONLINE' && !componentHealth.healthy ? 'DEAD' : status;

    const record: WorkerHeartbeat = {
      workerId: this.workerId,
      workerType: 'CYCLE_WORKER',
      hostname: this.hostname,
      pid: this.pid,
      status: finalStatus,
      startedAt: this.startedAt,
      lastHeartbeatAt: now,
      activeCycleIds,
      activeJobsCount: activeCycleIds.length,
      concurrencyLimit: this.concurrencyLimit,
      metadata: {
        nodeVersion: process.version,
        platform: process.platform,
        uptimeSeconds: Math.floor(process.uptime()),
        allComponentsHealthy: componentHealth.healthy,
        components: componentHealth.components,
      },
    };

    return this.heartbeatRepo.upsertHeartbeat(record);
  }

  public async reapDeadWorkers(thresholdMs = 60_000): Promise<number> {
    const cutoff = new Date(Date.now() - thresholdMs).toISOString();
    return this.heartbeatRepo.reapDeadWorkers(cutoff);
  }

  public async pruneStaleHeartbeats(thresholdMs = 60_000): Promise<number> {
    const cutoff = new Date(Date.now() - thresholdMs).toISOString();
    if (typeof this.heartbeatRepo.pruneStaleHeartbeats === 'function') {
      return this.heartbeatRepo.pruneStaleHeartbeats(cutoff, this.workerId);
    }
    return this.heartbeatRepo.reapDeadWorkers(cutoff);
  }
}
