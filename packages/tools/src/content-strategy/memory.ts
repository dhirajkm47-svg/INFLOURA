import type { ContentStrategy } from './types.js';

export interface IContentMemoryProvider {
  recordStrategy(strategy: ContentStrategy): Promise<void>;
  hasRecentStrategyWithFingerprint(fingerprint: string, windowDays?: number): Promise<boolean>;
  getRecentFingerprints(windowDays?: number): Promise<string[]>;
}

/**
 * In-memory historical content strategy memory provider (V1)
 */
export class InMemoryContentMemoryProvider implements IContentMemoryProvider {
  private memory = new Map<string, { strategy: ContentStrategy; recordedAt: number }>();

  public async recordStrategy(strategy: ContentStrategy): Promise<void> {
    this.memory.set(strategy.fingerprint, {
      strategy,
      recordedAt: Date.now(),
    });
  }

  public async hasRecentStrategyWithFingerprint(
    fingerprint: string,
    windowDays = 7
  ): Promise<boolean> {
    const entry = this.memory.get(fingerprint);
    if (!entry) return false;
    const windowMs = windowDays * 86400000;
    return Date.now() - entry.recordedAt <= windowMs;
  }

  public async getRecentFingerprints(windowDays = 7): Promise<string[]> {
    const now = Date.now();
    const windowMs = windowDays * 86400000;
    const results: string[] = [];
    for (const [fp, entry] of this.memory.entries()) {
      if (now - entry.recordedAt <= windowMs) {
        results.push(fp);
      }
    }
    return results;
  }

  public clear(): void {
    this.memory.clear();
  }
}
