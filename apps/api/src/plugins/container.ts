import type { DatabaseInstance } from '@infloura/database';
import {
  createApplicationContext,
  type ApplicationContext,
  type ApplicationContextOptions,
  type ApplicationRepositories,
} from '@infloura/tools';

export type ApiRepositories = ApplicationRepositories;
export type ApiContext = ApplicationContext;

/**
 * Instantiates the standard application context and repositories from a database instance
 */
export function createRepositories(instance: DatabaseInstance): ApplicationRepositories {
  const context = createApplicationContext({ dbInstance: instance });
  return context.repositories;
}

/**
 * Creates the complete application context for the API layer (and background workers).
 */
export function createApiContext(options?: ApplicationContextOptions): ApplicationContext {
  return createApplicationContext(options);
}
