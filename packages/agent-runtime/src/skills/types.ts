import type { z } from 'zod';
import type { MarketingSkillMetadataSchema } from './schemas.js';

/**
 * Raw metadata inferred from the Zod schema
 */
export type RawMarketingSkillMetadata = z.infer<typeof MarketingSkillMetadataSchema>;

/**
 * Validated metadata extracted from a SKILL.md YAML frontmatter block.
 * Uses readonly arrays for immutability guarantees.
 */
export interface MarketingSkillMetadata {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly taskTypes: readonly string[];
  readonly tags: readonly string[];
  readonly description: string;
  readonly allowedTools?: readonly string[] | undefined;
  readonly requiredTools?: readonly string[] | undefined;
}

/**
 * Fully parsed and validated procedural marketing skill
 */
export interface MarketingSkill {
  /** Validated frontmatter metadata */
  readonly metadata: Readonly<MarketingSkillMetadata>;
  /** Markdown instructional body (content after frontmatter delimiter) */
  readonly content: string;
  /** Raw frontmatter string (preserved for auditing/verification) */
  readonly rawFrontmatter?: string | undefined;
}

/**
 * Options for parsing a skill document
 */
export interface ParseSkillOptions {
  /** If specified, validates that metadata.id matches the directory name */
  readonly expectedDirectoryName?: string | undefined;
}

/**
 * Options for configuring the MarketingSkillEngine
 */
export interface SkillEngineOptions {
  /** Path to root directory containing skill subdirectories */
  readonly skillsDir: string;
  /** If true, aborts initialization immediately on the first discovery failure */
  readonly failFast?: boolean | undefined;
}

/**
 * Options for task skill lookup
 */
export interface GetSkillsOptions {
  /** Maximum number of skills to return */
  readonly limit?: number | undefined;
}

/**
 * Structured health inspection status of the skill discovery engine
 */
export interface SkillEngineHealth {
  readonly status: 'healthy' | 'degraded';
  readonly skillCount: number;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

/**
 * Hard limit for SKILL.md file size: exactly 64 KiB (65,536 bytes)
 */
export const MAX_SKILL_FILE_SIZE_BYTES = 65_536;

/**
 * Provisional upper bound for injected skills in characters (~1,143 tokens).
 * NOTE: This is a provisional upper bound, not proof of context safety or verified server context.
 */
export const PROVISIONAL_MAX_SKILL_BUDGET_CHARS = 4_000;
