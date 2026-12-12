import { z } from 'zod';
import { SkillValidationError } from './errors.js';

/**
 * Strict Zod schema for SKILL.md YAML frontmatter metadata.
 * Uses .strict() to reject any unknown or undeclared keys.
 */
export const MarketingSkillMetadataSchema = z
  .object({
    id: z
      .string({ required_error: 'Skill "id" is required' })
      .min(1, 'Skill "id" must be non-empty')
      .max(64, 'Skill "id" must not exceed 64 characters')
      .regex(/^[a-z0-9-]+$/, 'Skill "id" must consist of lowercase alphanumeric characters and hyphens only'),
    name: z
      .string({ required_error: 'Skill "name" is required' })
      .min(1, 'Skill "name" must be non-empty')
      .max(100, 'Skill "name" must not exceed 100 characters'),
    version: z
      .string({ required_error: 'Skill "version" is required' })
      .regex(/^\d+\.\d+\.\d+$/, 'Skill "version" must follow semver format (e.g. 1.0.0)'),
    taskTypes: z
      .array(
        z
          .string()
          .min(1, 'taskType item must be non-empty')
          .max(50, 'taskType item must not exceed 50 characters')
          .regex(/^[a-zA-Z0-9_*-]+$/, 'taskType contains invalid characters'),
        { required_error: 'Skill "taskTypes" is required' }
      )
      .min(1, 'Skill "taskTypes" must contain at least one task type'),
    tags: z
      .array(
        z
          .string()
          .min(1, 'tag item must be non-empty')
          .max(50, 'tag item must not exceed 50 characters')
      )
      .default([]),
    description: z
      .string({ required_error: 'Skill "description" is required' })
      .min(1, 'Skill "description" must be non-empty')
      .max(500, 'Skill "description" must not exceed 500 characters'),
    allowedTools: z
      .array(
        z
          .string()
          .min(1, 'Tool name must be non-empty')
          .max(64, 'Tool name must not exceed 64 characters')
          .regex(/^[a-zA-Z0-9_-]+$/, 'Tool name must contain alphanumeric characters, underscores, or hyphens only')
      )
      .max(50, 'Cannot specify more than 50 allowed tools')
      .refine(
        (tools) => !tools || new Set(tools).size === tools.length,
        'Skill "allowedTools" contains duplicate tool names'
      )
      .optional(),
    requiredTools: z
      .array(
        z
          .string()
          .min(1, 'Tool name must be non-empty')
          .max(64, 'Tool name must not exceed 64 characters')
          .regex(/^[a-zA-Z0-9_-]+$/, 'Tool name must contain alphanumeric characters, underscores, or hyphens only')
      )
      .max(50, 'Cannot specify more than 50 required tools')
      .refine(
        (tools) => !tools || new Set(tools).size === tools.length,
        'Skill "requiredTools" contains duplicate tool names'
      )
      .optional(),
  })
  .strict()
  .refine(
    (data) => {
      if (!data.allowedTools || !data.requiredTools) return true;
      const allowedSet = new Set(data.allowedTools);
      return data.requiredTools.every((t) => allowedSet.has(t));
    },
    {
      message: 'All tools in "requiredTools" must also be declared in "allowedTools"',
      path: ['requiredTools'],
    }
  );

/**
 * Validates task metadata skillIds field if explicitly requested by a task.
 * Enforces bounded array (max 10 IDs) and strict lowercase slug format.
 */
export const SkillIdsMetadataSchema = z
  .array(
    z
      .string()
      .min(1, 'Skill id must be non-empty')
      .max(64, 'Skill id must not exceed 64 characters')
      .regex(/^[a-z0-9-]+$/, 'Skill id must be lowercase alphanumeric with hyphens')
  )
  .max(10, 'Cannot request more than 10 explicit skills')
  .optional();

/**
 * Validates that directory name strictly matches metadata.id.
 * Throws SkillValidationError if mismatched or empty.
 */
export function validateSkillDirectoryMatch(metadataId: string, directoryName: string): void {
  if (!directoryName || directoryName.trim() === '') {
    throw new SkillValidationError('Directory name must be non-empty', metadataId);
  }
  if (metadataId !== directoryName) {
    throw new SkillValidationError(
      `Skill directory name '${directoryName}' does not match metadata.id '${metadataId}'`,
      metadataId
    );
  }
}
