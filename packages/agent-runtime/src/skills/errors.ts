import { AgentRuntimeError } from '../errors/runtime-errors.js';

/**
 * Base abstract error class for all marketing skill engine errors
 */
export abstract class SkillError extends AgentRuntimeError {
  constructor(
    message: string,
    public readonly skillId?: string | undefined,
    originalError?: unknown
  ) {
    super(message, undefined, undefined, false, originalError);
    this.name = this.constructor.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when frontmatter syntax parsing fails (invalid YAML grammar, duplicate keys, tabs, etc.)
 */
export class SkillParseError extends SkillError {
  public readonly code = 'SKILL_PARSE_ERROR';

  constructor(message: string, skillId?: string | undefined, originalError?: unknown) {
    super(`Skill frontmatter parse error: ${message}`, skillId, originalError);
  }
}

/**
 * Thrown when metadata schema validation fails or directory name does not match metadata.id
 */
export class SkillValidationError extends SkillError {
  public readonly code = 'SKILL_VALIDATION_ERROR';

  constructor(message: string, skillId?: string | undefined, originalError?: unknown) {
    super(`Skill validation error: ${message}`, skillId, originalError);
  }
}

/**
 * Thrown when security constraints are violated (e.g. path traversal, symlinks, delimiter escaping)
 */
export class SkillSecurityError extends SkillError {
  public readonly code = 'SKILL_SECURITY_ERROR';

  constructor(message: string, skillId?: string | undefined, originalError?: unknown) {
    super(`Skill security error: ${message}`, skillId, originalError);
  }
}

/**
 * Thrown when an active skill requires tools that are missing or inaccessible in the runtime environment
 */
export class SkillMissingRequiredToolError extends SkillError {
  public readonly code = 'SKILL_MISSING_REQUIRED_TOOL';

  constructor(
    skillId: string,
    public readonly missingTools: readonly string[],
    public readonly availableTools: readonly string[]
  ) {
    super(
      `Skill "${skillId}" requires tools that are not available: [${missingTools.join(', ')}]. Available tools: [${availableTools.join(', ')}]`,
      skillId
    );
  }
}

/**
 * Thrown when an active skill declares an allowed tool that does not exist in the tool registry
 */
export class SkillUnknownDeclaredToolError extends SkillError {
  public readonly code = 'SKILL_UNKNOWN_DECLARED_TOOL';

  constructor(
    skillId: string,
    public readonly unknownTool: string,
    public readonly availableTools: readonly string[]
  ) {
    super(
      `Skill "${skillId}" declares unknown tool "${unknownTool}". Available registered tools: [${availableTools.join(', ')}]`,
      skillId
    );
  }
}

/**
 * Thrown when an active skill declares an allowed tool that is inaccessible under caller scopes
 */
export class SkillInaccessibleDeclaredToolError extends SkillError {
  public readonly code = 'SKILL_INACCESSIBLE_DECLARED_TOOL';

  constructor(
    skillId: string,
    public readonly toolName: string,
    public readonly requiredScopes: readonly string[],
    public readonly callerScopes: readonly string[]
  ) {
    super(
      `Skill "${skillId}" declares tool "${toolName}" requiring scopes [${requiredScopes.join(', ')}], which is inaccessible under caller scopes [${callerScopes.join(', ')}]`,
      skillId
    );
  }
}

/**
 * Thrown or recorded when a tool invocation is unauthorized under active skill policy
 */
export class SkillUnauthorizedToolError extends SkillError {
  public readonly code = 'SKILL_UNAUTHORIZED_TOOL';

  constructor(
    toolName: string,
    public readonly permittedTools: readonly string[],
    skillId?: string | undefined
  ) {
    super(
      `Unauthorized tool call: Tool "${toolName}" is not permitted under active skill policy. Permitted tools: [${permittedTools.join(', ')}]`,
      skillId
    );
  }
}
