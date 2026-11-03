import { z } from 'zod';
import type {
  ToolCategory,
  ToolRiskLevel,
  ToolAvailabilityStatus,
  ToolContext,
} from '../types/index.js';

/**
 * Standard governed tool definition contract
 */
export interface ITool<TInput = unknown, TOutput = unknown> {
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly category: ToolCategory;
  readonly riskLevel: ToolRiskLevel;
  readonly requiredScopes: string[];
  readonly requiresApproval: boolean;
  readonly inputSchema: z.ZodType<TInput, z.ZodTypeDef, any>;
  readonly outputSchema?: z.ZodType<TOutput, z.ZodTypeDef, any> | undefined;

  /**
   * Evaluates if the tool is currently available for execution
   */
  checkAvailability(): Promise<ToolAvailabilityStatus>;

  /**
   * Executes the tool's core logic with validated input and context
   */
  execute(input: TInput, context: ToolContext): Promise<TOutput>;
}
