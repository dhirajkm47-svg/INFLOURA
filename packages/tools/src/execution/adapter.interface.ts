import type { ExecutionContext } from './types.js';

export type ExecutionErrorCategory =
  | 'NETWORK_TIMEOUT'
  | 'RATE_LIMITED'
  | 'SERVICE_UNAVAILABLE'
  | 'AUTHENTICATION_FAILED'
  | 'INVALID_PAYLOAD'
  | 'POLICY_VIOLATION'
  | 'UNKNOWN_ERROR';

export interface AdapterExecutionOutput {
  success: boolean;
  externalReferenceId?: string | undefined;
  executedAt?: string | undefined;
  isRetryable: boolean;
  errorCategory?: ExecutionErrorCategory | undefined;
  errorMessage?: string | undefined;
  safeMetadata?: Record<string, unknown> | undefined;
}

export interface IExecutionAdapter {
  readonly channelName: string;
  execute(context: ExecutionContext): Promise<AdapterExecutionOutput>;
}
