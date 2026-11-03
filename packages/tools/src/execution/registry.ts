import type { IExecutionAdapter } from './adapter.interface.js';
import { AdapterNotFoundError } from './errors.js';

/**
 * Governed Registry for Execution Adapters
 */
export class AdapterRegistry {
  private readonly adapters = new Map<string, IExecutionAdapter>();

  constructor(initialAdapters?: IExecutionAdapter[]) {
    if (initialAdapters) {
      for (const adapter of initialAdapters) {
        this.register(adapter);
      }
    }
  }

  public register(adapter: IExecutionAdapter): void {
    const key = adapter.channelName.toUpperCase().trim();
    this.adapters.set(key, adapter);
  }

  public resolve(channelName: string): IExecutionAdapter {
    const key = channelName.toUpperCase().trim();
    const adapter = this.adapters.get(key);

    if (!adapter) {
      throw new AdapterNotFoundError(channelName);
    }

    return adapter;
  }

  public has(channelName: string): boolean {
    const key = channelName.toUpperCase().trim();
    return this.adapters.has(key);
  }

  public listChannels(): string[] {
    return Array.from(this.adapters.keys());
  }
}
