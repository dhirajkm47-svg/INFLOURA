import type { MarketingCycle, WorkerHeartbeat, WorkerStatus } from '@infloura/schemas';

export interface WorkerOptions {
  workerId?: string | undefined;
  hostname?: string | undefined;
  concurrencyLimit?: number | undefined; // default: 2
  pollIntervalMs?: number | undefined; // default: 5000 ms (5s)
  leaseDurationMs?: number | undefined; // default: 300_000 ms (5 minutes)
  heartbeatIntervalMs?: number | undefined; // default: 30_000 ms (30s)
  autoStart?: boolean | undefined;
}

export interface ComponentHealthCheck {
  name: string;
  isHealthy: () => boolean;
  getLastActivityAt?: () => string | null;
}

export interface IMarketingCycleWorker {
  readonly workerId: string;
  start(): void;
  stop(): Promise<void>;
  isRunning(): boolean;
  isStalled(maxStallMs?: number): boolean;
  getLastTickAt(): string | null;
  getActiveCycleIds(): string[];
  claimNextRunnableCycle(): Promise<MarketingCycle | null>;
  tick(): Promise<MarketingCycle | null>;
}

export interface IHeartbeatService {
  start(): void;
  stop(): Promise<void>;
  isRunning(): boolean;
  getStartedAtMs(): number;
  registerComponent(name: string, check: ComponentHealthCheck): void;
  emitHeartbeat(activeCycleIds: string[], status?: WorkerStatus): Promise<WorkerHeartbeat>;
  reapDeadWorkers(thresholdMs?: number): Promise<number>;
  pruneStaleHeartbeats?(thresholdMs?: number): Promise<number>;
}
