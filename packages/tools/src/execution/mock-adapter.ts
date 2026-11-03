import crypto from 'node:crypto';
import type {
  AdapterExecutionOutput,
  IExecutionAdapter,
} from './adapter.interface.js';
import type { ExecutionContext } from './types.js';

export type MockAdapterBehaviorMode =
  | 'SUCCESS'
  | 'TRANSIENT_TIMEOUT'
  | 'TRANSIENT_RATE_LIMITED'
  | 'PERMANENT_AUTH_FAILURE'
  | 'PERMANENT_POLICY_VIOLATION'
  | 'DYNAMIC_TRIGGER';

/**
 * Deterministic ₹0 Offline Mock Execution Adapter for V1 testing and simulation.
 */
export class MockExecutionAdapter implements IExecutionAdapter {
  constructor(
    public readonly channelName: string = 'INSTAGRAM',
    private behaviorMode: MockAdapterBehaviorMode = 'DYNAMIC_TRIGGER'
  ) {}

  public setBehaviorMode(mode: MockAdapterBehaviorMode): void {
    this.behaviorMode = mode;
  }

  public async execute(context: ExecutionContext): Promise<AdapterExecutionOutput> {
    const mode = this.resolveMode(context);

    switch (mode) {
      case 'TRANSIENT_TIMEOUT':
        return {
          success: false,
          isRetryable: true,
          errorCategory: 'NETWORK_TIMEOUT',
          errorMessage: 'Request to destination channel timed out after 30000ms (ETIMEDOUT).',
          safeMetadata: {
            simulatedError: 'TIMEOUT',
            channel: this.channelName,
          },
        };

      case 'TRANSIENT_RATE_LIMITED':
        return {
          success: false,
          isRetryable: true,
          errorCategory: 'RATE_LIMITED',
          errorMessage: 'Destination channel API rate limit reached (HTTP 429 Too Many Requests).',
          safeMetadata: {
            simulatedError: 'RATE_LIMIT',
            retryAfterSeconds: 30,
            channel: this.channelName,
          },
        };

      case 'PERMANENT_AUTH_FAILURE':
        return {
          success: false,
          isRetryable: false,
          errorCategory: 'AUTHENTICATION_FAILED',
          errorMessage: 'Channel authorization revoked or invalid OAuth token (HTTP 401 Unauthorized). Sensitive token was redacted.',
          safeMetadata: {
            simulatedError: 'AUTH_REVOKED',
            channel: this.channelName,
          },
        };

      case 'PERMANENT_POLICY_VIOLATION':
        return {
          success: false,
          isRetryable: false,
          errorCategory: 'POLICY_VIOLATION',
          errorMessage: 'Post rejected by destination channel content safety and spam policy filter (HTTP 403 Forbidden).',
          safeMetadata: {
            simulatedError: 'POLICY_FILTER',
            channel: this.channelName,
          },
        };

      case 'SUCCESS':
      default: {
        const refId = `mock_pub_${this.channelName.toLowerCase()}_${crypto.randomUUID().slice(0, 8)}`;
        return {
          success: true,
          externalReferenceId: refId,
          isRetryable: false,
          safeMetadata: {
            channel: this.channelName,
            publishedPlatformId: refId,
            simulatedReachEstimate: 1500,
          },
        };
      }
    }
  }

  private resolveMode(context: ExecutionContext): MockAdapterBehaviorMode {
    if (this.behaviorMode !== 'DYNAMIC_TRIGGER') {
      return this.behaviorMode;
    }

    const titleLower = context.content.title.toLowerCase();
    const hookLower = context.content.hookText.toLowerCase();

    if (titleLower.includes('simulate timeout') || hookLower.includes('simulate timeout')) {
      return 'TRANSIENT_TIMEOUT';
    }
    if (titleLower.includes('simulate rate limit') || hookLower.includes('simulate rate limit')) {
      return 'TRANSIENT_RATE_LIMITED';
    }
    if (titleLower.includes('simulate auth failure') || hookLower.includes('simulate auth failure')) {
      return 'PERMANENT_AUTH_FAILURE';
    }
    if (titleLower.includes('simulate policy violation') || hookLower.includes('simulate policy violation')) {
      return 'PERMANENT_POLICY_VIOLATION';
    }

    return 'SUCCESS';
  }
}
