/**
 * Declarative capability flags supported by a specific runtime adapter
 */
export interface AgentRuntimeCapabilities {
  supportsToolCalling: boolean;
  supportsStructuredOutput: boolean;
  supportsStreaming: boolean;
  supportsCancellation: boolean;
  supportsScheduledExecution: boolean;
  supportsMediaGeneration: boolean;
  supportsBrowserAccess: boolean;
  supportsFileSystemAccess: boolean;
  maxContextTokens?: number | undefined;
  supportedModels: string[];
}

/**
 * Health status categorization for runtime monitoring
 */
export type AgentRuntimeHealthStatus = 'HEALTHY' | 'DEGRADED' | 'UNAVAILABLE';

/**
 * Runtime health inspection report
 */
export interface AgentRuntimeHealth {
  status: AgentRuntimeHealthStatus;
  runtimeName: string;
  version: string;
  adapterType: string;
  uptimeSeconds: number;
  lastCheckedAt: string; // ISO 8601
  message?: string | undefined;
}
