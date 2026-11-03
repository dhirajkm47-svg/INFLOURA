/**
 * Neutral functional categories for tool classification and runtime discovery
 */
export type ToolCategory =
  | 'WEB_RESEARCH'
  | 'TREND_INTELLIGENCE'
  | 'INSTAFLOW_DATA'
  | 'ANALYTICS'
  | 'CONTENT_GENERATION'
  | 'CONTENT_STORAGE'
  | 'MARKETING_MEMORY'
  | 'PUBLISHING'
  | 'COMMUNICATIONS';

/**
 * Risk classification dictating execution safety and approval requirements
 */
export type ToolRiskLevel =
  | 'READ_ONLY'
  | 'LOW_RISK_WRITE'
  | 'HIGH_RISK_WRITE'
  | 'EXTERNAL_ACTION';

/**
 * Availability status of a registered tool
 */
export type ToolAvailabilityStatus = 'AVAILABLE' | 'DISABLED' | 'UNAVAILABLE';

/**
 * Execution outcome status of a tool invocation
 */
export type ToolExecutionStatus =
  | 'SUCCEEDED'
  | 'FAILED'
  | 'APPROVAL_REQUIRED'
  | 'CANCELLED'
  | 'TIMEOUT';
