import type { ToolAvailabilityStatus } from '../types/index.js';
import type { RawSearchResponse, ProviderSearchOptions } from './types.js';

/**
 * Provider-neutral interface for external or in-memory web research engines
 */
export interface IWebResearchProvider {
  /**
   * Unique identifier name for the research provider (e.g. 'mock-web-provider', 'searxng-provider')
   */
  readonly name: string;

  /**
   * Version of the provider implementation
   */
  readonly version: string;

  /**
   * Checks whether the underlying research backend is accessible and ready
   */
  checkAvailability(): Promise<ToolAvailabilityStatus>;

  /**
   * Performs the search query and returns raw search results
   */
  search(query: string, options: ProviderSearchOptions): Promise<RawSearchResponse>;
}
