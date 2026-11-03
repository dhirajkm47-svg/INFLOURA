import type {
  IToolRegistry,
  IToolExecutor,
  ITool,
} from '@infloura/tools';
import type { AgentToolDefinition } from '../types/task.types.js';
import type { ToolExecutionResult, ToolContext } from '@infloura/tools';
import { ReActContextBuilder } from './context-builder.js';

export interface ToolBridgeExecutionInput {
  toolName: string;
  arguments: Record<string, unknown>;
  toolContext: ToolContext;
}

/**
 * Sanitized Tool Bridge
 * Translates between Tool Registry and LLM Tool Definitions without exposing implementation internals.
 */
export class ToolBridge {
  constructor(
    private readonly registry: IToolRegistry,
    private readonly executor: IToolExecutor
  ) {}

  /**
   * Generates sanitized tool definitions suitable for LLM prompt context.
   * Never exposes internal classes, database tables, or sensitive endpoints.
   */
  public getSanitizedToolDefinitions(allowedScopes: string[] = ['*']): AgentToolDefinition[] {
    const isSuperAdmin = allowedScopes.includes('*');
    const registeredTools = this.registry.list();

    const accessibleTools = registeredTools.filter((tool: ITool) => {
      if (isSuperAdmin) return true;
      if (tool.requiredScopes.length === 0) return true;
      return tool.requiredScopes.some((scope) => allowedScopes.includes(scope));
    });

    return accessibleTools.map((tool: ITool) => {
      // Safe schema description
      let parametersSchema: Record<string, unknown> = { type: 'object', properties: {} };

      try {
        // Attempt to extract shape from Zod object schema if available
        if ('shape' in (tool.inputSchema as any) && typeof (tool.inputSchema as any).shape === 'object') {
          const shape = (tool.inputSchema as any).shape;
          const properties: Record<string, unknown> = {};
          for (const key of Object.keys(shape)) {
            const field = shape[key];
            properties[key] = {
              type: field?._def?.typeName ? field._def.typeName.replace('Zod', '').toLowerCase() : 'unknown',
              description: field?.description || `Parameter: ${key}`,
            };
          }
          parametersSchema = {
            type: 'object',
            properties,
          };
        }
      } catch {
        parametersSchema = { type: 'object', description: 'Governed input parameters' };
      }

      return {
        name: tool.name,
        description: `${tool.description} (Category: ${tool.category}, Risk: ${tool.riskLevel}${tool.requiresApproval ? ', Approval Required' : ''})`,
        parametersSchema,
      };
    });
  }

  /**
   * Forwards tool execution to the authoritative StandardToolExecutor.
   */
  public async executeTool(input: ToolBridgeExecutionInput): Promise<{
    result: ToolExecutionResult<unknown>;
    formattedOutput: string;
  }> {
    const result = await this.executor.execute({
      toolName: input.toolName,
      input: input.arguments,
      context: input.toolContext,
    });

    let formattedOutput: string;

    if (result.status === 'APPROVAL_REQUIRED') {
      formattedOutput = JSON.stringify({
        status: 'APPROVAL_REQUIRED',
        actionType: result.pendingAction?.actionType,
        payloadHash: result.pendingAction?.payloadHash,
        reasoning: result.pendingAction?.reasoning,
        notice: 'Execution intercepted. Human operator approval is required before this action can be executed.',
      });
    } else if (result.status === 'SUCCEEDED') {
      const outputText =
        typeof result.output === 'object' && result.output !== null
          ? JSON.stringify(result.output, null, 2)
          : String(result.output);

      // If output is from web research, wrap in untrusted boundary
      if (input.toolName.includes('web') || input.toolName.includes('search') || input.toolName.includes('research')) {
        formattedOutput = ReActContextBuilder.wrapUntrustedData(outputText, `TOOL_${input.toolName}`);
      } else {
        formattedOutput = outputText;
      }
    } else {
      formattedOutput = JSON.stringify({
        status: result.status,
        error: result.errorMessage || 'Tool execution failed',
      });
    }

    return { result, formattedOutput };
  }
}
