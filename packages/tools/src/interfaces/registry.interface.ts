import type {
  ToolDescriptor,
  ToolFilterCriteria,
} from '../types/index.js';
import type { ITool } from './tool.interface.js';

/**
 * Registry interface for governed tool registration, lookup, and discovery
 */
export interface IToolRegistry {
  /**
   * Registers a tool instance. Throws if a tool with the same name is already registered.
   */
  register(tool: ITool<any, any>): void;

  /**
   * Unregisters a tool by name. Returns true if removed, false if not found.
   */
  unregister(toolName: string): boolean;

  /**
   * Retrieves a tool by name, or undefined if not registered.
   */
  get(toolName: string): ITool<any, any> | undefined;

  /**
   * Checks if a tool is registered.
   */
  has(toolName: string): boolean;

  /**
   * Lists registered tool instances matching optional filter criteria.
   */
  list(filter?: ToolFilterCriteria): ITool<any, any>[];

  /**
   * Generates safe, public discovery descriptors for the agent runtime.
   */
  discover(filter?: ToolFilterCriteria): Promise<ToolDescriptor[]>;

  /**
   * Returns the count of registered tools.
   */
  count(): number;
}
