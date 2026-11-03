import type { ITool, IToolRegistry } from '../interfaces/index.js';
import type { ToolDescriptor, ToolFilterCriteria } from '../types/index.js';

/**
 * In-memory concrete implementation of IToolRegistry
 */
export class InMemoryToolRegistry implements IToolRegistry {
  private readonly tools = new Map<string, ITool<any, any>>();

  register(tool: ITool<any, any>): void {
    if (!tool.name || typeof tool.name !== 'string') {
      throw new Error('Cannot register tool with empty or non-string name');
    }

    if (this.tools.has(tool.name)) {
      throw new Error(`Duplicate tool registration: tool '${tool.name}' is already registered`);
    }

    this.tools.set(tool.name, tool);
  }

  unregister(toolName: string): boolean {
    return this.tools.delete(toolName);
  }

  get(toolName: string): ITool<any, any> | undefined {
    return this.tools.get(toolName);
  }

  has(toolName: string): boolean {
    return this.tools.has(toolName);
  }

  list(filter?: ToolFilterCriteria): ITool<any, any>[] {
    const all = Array.from(this.tools.values());

    if (!filter) {
      return all;
    }

    return all.filter((tool) => {
      if (filter.category && tool.category !== filter.category) {
        return false;
      }
      if (filter.riskLevel && tool.riskLevel !== filter.riskLevel) {
        return false;
      }
      if (
        filter.requiresApproval !== undefined &&
        tool.requiresApproval !== filter.requiresApproval
      ) {
        return false;
      }
      return true;
    });
  }

  async discover(filter?: ToolFilterCriteria): Promise<ToolDescriptor[]> {
    const matching = this.list(filter);
    const descriptors: ToolDescriptor[] = [];

    for (const tool of matching) {
      const availability = await tool.checkAvailability();

      if (filter?.status && availability !== filter.status) {
        continue;
      }

      // Safe parameter schema representation (avoids exposing internal function references)
      let parametersJsonSchema: Record<string, unknown> = { type: 'object' };
      if (tool.inputSchema && typeof (tool.inputSchema as any)._def === 'object') {
        parametersJsonSchema = {
          type: 'object',
          description: `Zod schema for ${tool.name} input`,
        };
      }

      descriptors.push({
        name: tool.name,
        description: tool.description,
        version: tool.version,
        category: tool.category,
        riskLevel: tool.riskLevel,
        requiredScopes: [...tool.requiredScopes],
        requiresApproval: tool.requiresApproval,
        availability,
        parametersJsonSchema,
      });
    }

    return descriptors;
  }

  count(): number {
    return this.tools.size;
  }
}
