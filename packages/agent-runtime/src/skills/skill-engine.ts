import fs from 'node:fs';
import path from 'node:path';
import type { AgentTask } from '../types/index.js';
import { parseSkillContent } from './frontmatter-parser.js';
import { SkillIdsMetadataSchema } from './schemas.js';
import { SkillSecurityError, SkillValidationError } from './errors.js';
import {
  MAX_SKILL_FILE_SIZE_BYTES,
  type MarketingSkill,
  type SkillEngineOptions,
  type GetSkillsOptions,
  type SkillEngineHealth,
} from './types.js';

/**
 * Reads a SKILL.md file with a hard 64 KiB bounded read, handling short reads
 * and checking for concurrent expansion via a 1-byte overflow read.
 *
 * NOTE ON TOCTOU:
 * In Node.js userspace, checking path containment or symlinks before opening a file
 * does not cryptographically bind the open file descriptor to the path checked (no userspace
 * frealpath or atomic openat2 RESOLVE_BENEATH). Under Infloura's threat model, skill files
 * are static, repository-owned assets packaged with the application. The bounded buffer read
 * and handle-level stat/overflow checks provide defense-in-depth against oversized reads.
 */
export async function readBoundedSkillFile(
  filePath: string,
  expectedDirectoryName?: string
): Promise<MarketingSkill> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    if (stat.size > MAX_SKILL_FILE_SIZE_BYTES) {
      throw new SkillValidationError(
        `Skill file initial size (${stat.size} bytes) exceeds 64 KiB limit (${MAX_SKILL_FILE_SIZE_BYTES} bytes)`
      );
    }

    const buffer = Buffer.alloc(MAX_SKILL_FILE_SIZE_BYTES);
    let totalBytesRead = 0;

    // Loop to correctly handle short reads
    while (totalBytesRead < MAX_SKILL_FILE_SIZE_BYTES) {
      const { bytesRead } = await handle.read(
        buffer,
        totalBytesRead,
        MAX_SKILL_FILE_SIZE_BYTES - totalBytesRead,
        totalBytesRead
      );
      if (bytesRead === 0) {
        break;
      }
      totalBytesRead += bytesRead;
    }

    // Read 1 additional byte at offset MAX_SKILL_FILE_SIZE_BYTES to detect concurrent expansion
    const overflowBuffer = Buffer.alloc(1);
    const { bytesRead: extraBytes } = await handle.read(
      overflowBuffer,
      0,
      1,
      MAX_SKILL_FILE_SIZE_BYTES
    );
    if (extraBytes > 0) {
      throw new SkillValidationError(
        `Skill file expanded concurrently beyond 64 KiB limit (${MAX_SKILL_FILE_SIZE_BYTES} bytes)`
      );
    }

    const rawContent = buffer.subarray(0, totalBytesRead).toString('utf-8');
    const parseOptions = expectedDirectoryName !== undefined ? { expectedDirectoryName } : undefined;
    return parseSkillContent(rawContent, parseOptions);
  } finally {
    await handle.close();
  }
}

/**
 * MarketingSkillEngine
 * Discovers, validates, and manages directory-based procedural skills (skillsDir/<skill-id>/SKILL.md).
 * Maintains an immutable snapshot in memory and executes synchronous task-skill lookups with zero I/O.
 */
export class MarketingSkillEngine {
  readonly #options: SkillEngineOptions;
  readonly #registry: Map<string, Readonly<MarketingSkill>>;
  readonly #errors: readonly string[];
  readonly #warnings: readonly string[];

  private constructor(
    options: SkillEngineOptions,
    registry: Map<string, Readonly<MarketingSkill>>,
    errors: readonly string[],
    warnings: readonly string[]
  ) {
    this.#options = Object.freeze({ ...options });
    this.#registry = registry;
    this.#errors = Object.freeze([...errors]);
    this.#warnings = Object.freeze([...warnings]);
  }

  /**
   * Asynchronous factory to initialize a MarketingSkillEngine instance.
   * Performs base canonicalization, directory discovery, security gating, and registry population.
   */
  public static async initialize(options: SkillEngineOptions): Promise<MarketingSkillEngine> {
    if (!options.skillsDir || typeof options.skillsDir !== 'string' || options.skillsDir.trim() === '') {
      throw new SkillValidationError('skillsDir option must be a non-empty string');
    }

    let canonicalBaseDir: string;
    try {
      canonicalBaseDir = await fs.promises.realpath(options.skillsDir);
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        // Non-existent directory: initialize empty degraded engine
        return new MarketingSkillEngine(
          options,
          new Map(),
          [`Skills root directory does not exist: "${options.skillsDir}"`],
          []
        );
      }
      const msg = `Failed to resolve skills directory "${options.skillsDir}": ${err?.message ?? String(err)}`;
      if (options.failFast) {
        throw new SkillSecurityError(msg, undefined, err);
      }
      return new MarketingSkillEngine(options, new Map(), [msg], []);
    }

    // Verify canonical base is a directory
    try {
      const baseStat = await fs.promises.stat(canonicalBaseDir);
      if (!baseStat.isDirectory()) {
        const msg = `Configured skillsDir is not a directory: "${canonicalBaseDir}"`;
        if (options.failFast) {
          throw new SkillValidationError(msg);
        }
        return new MarketingSkillEngine(options, new Map(), [msg], []);
      }
    } catch (err: any) {
      const msg = `Failed to stat canonical skills directory "${canonicalBaseDir}": ${err?.message ?? String(err)}`;
      if (options.failFast) {
        throw new SkillSecurityError(msg, undefined, err);
      }
      return new MarketingSkillEngine(options, new Map(), [msg], []);
    }

    // Discover entries in root directory
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(canonicalBaseDir, { withFileTypes: true });
    } catch (err: any) {
      const msg = `Failed to read skills directory "${canonicalBaseDir}": ${err?.message ?? String(err)}`;
      if (options.failFast) {
        throw new SkillSecurityError(msg, undefined, err);
      }
      return new MarketingSkillEngine(options, new Map(), [msg], []);
    }

    // Sort entries for deterministic discovery ordering
    entries.sort((a, b) => a.name.localeCompare(b.name));

    const errors: string[] = [];
    const warnings: string[] = [];
    const candidateSkills = new Map<string, Readonly<MarketingSkill>>();
    const idToDirectories = new Map<string, string[]>();
    const conflictingIds = new Set<string>();

    for (const entry of entries) {
      // Reject symlinks and junctions at root immediately
      if (entry.isSymbolicLink()) {
        const err = new SkillSecurityError(
          `Symbolic links and junctions are forbidden for skill directory: "${entry.name}"`,
          entry.name
        );
        if (options.failFast) throw err;
        errors.push(err.message);
        continue;
      }

      // Ignore non-directories at root (e.g. README.md, files)
      if (!entry.isDirectory()) {
        continue;
      }

      const candidateDirName = entry.name;

      // Validate candidate directory name matches slug format ^[a-z0-9-]+$
      if (!/^[a-z0-9-]+$/.test(candidateDirName)) {
        warnings.push(
          `Ignoring candidate directory "${candidateDirName}": name must consist of lowercase alphanumeric characters and hyphens`
        );
        continue;
      }

      const candidateDirPath = path.join(canonicalBaseDir, candidateDirName);

      // Robust path containment check (prevents path traversal)
      const rel = path.relative(canonicalBaseDir, candidateDirPath);
      if (rel.startsWith('..') || path.isAbsolute(rel) || rel.includes('\0')) {
        const err = new SkillSecurityError(`Path traversal detected for candidate directory: "${candidateDirName}"`);
        if (options.failFast) throw err;
        errors.push(err.message);
        continue;
      }

      // Check directory lstat for symlinks and Windows junctions
      try {
        const dirLstat = await fs.promises.lstat(candidateDirPath);
        if (dirLstat.isSymbolicLink()) {
          const err = new SkillSecurityError(
            `Symbolic links and junctions are forbidden for skill directory: "${candidateDirName}"`
          );
          if (options.failFast) throw err;
          errors.push(err.message);
          continue;
        }
      } catch (err: any) {
        const msg = `Failed to lstat directory "${candidateDirName}": ${err?.message ?? String(err)}`;
        if (options.failFast) throw new SkillSecurityError(msg, undefined, err);
        errors.push(msg);
        continue;
      }

      const skillFilePath = path.join(candidateDirPath, 'SKILL.md');

      // Check SKILL.md lstat
      let fileLstat: fs.Stats;
      try {
        fileLstat = await fs.promises.lstat(skillFilePath);
      } catch (err: any) {
        if (err?.code === 'ENOENT') {
          warnings.push(`Candidate directory "${candidateDirName}" is missing SKILL.md`);
          continue;
        }
        const msg = `Failed to inspect SKILL.md in "${candidateDirName}": ${err?.message ?? String(err)}`;
        if (options.failFast) throw new SkillSecurityError(msg, candidateDirName, err);
        errors.push(msg);
        continue;
      }

      if (fileLstat.isSymbolicLink()) {
        const err = new SkillSecurityError(
          `SKILL.md in "${candidateDirName}" must not be a symbolic link`,
          candidateDirName
        );
        if (options.failFast) throw err;
        errors.push(err.message);
        continue;
      }

      if (!fileLstat.isFile()) {
        const err = new SkillValidationError(
          `SKILL.md in "${candidateDirName}" is not a regular file`,
          candidateDirName
        );
        if (options.failFast) throw err;
        errors.push(err.message);
        continue;
      }

      // Read and parse skill content
      let skill: MarketingSkill;
      try {
        skill = await readBoundedSkillFile(skillFilePath);
      } catch (err: any) {
        if (options.failFast) throw err;
        errors.push(`Skill in "${candidateDirName}" failed validation: ${err?.message ?? String(err)}`);
        continue;
      }

      const skillId = skill.metadata.id;
      const seenDirs = idToDirectories.get(skillId) ?? [];
      seenDirs.push(candidateDirName);
      idToDirectories.set(skillId, seenDirs);

      if (seenDirs.length > 1) {
        conflictingIds.add(skillId);
      } else {
        candidateSkills.set(skillId, skill);
      }
    }

    // Exclude all conflicting duplicate IDs from the registry:
    // Never allow an arbitrary directory to win a duplicate-ID collision.
    for (const conflictId of conflictingIds) {
      candidateSkills.delete(conflictId);
      const dirs = idToDirectories.get(conflictId)?.join(', ') ?? 'unknown';
      const msg = `Duplicate skill ID "${conflictId}" detected across directories: [${dirs}]. Excluded from registry.`;
      if (options.failFast) {
        throw new SkillValidationError(msg, conflictId);
      }
      errors.push(msg);
    }

    // Enforce directory name equality for all non-conflicting skills:
    // Directory name must strictly equal metadata.id
    for (const [skillId] of Array.from(candidateSkills.entries())) {
      const dirs = idToDirectories.get(skillId);
      const dirName = dirs?.[0];
      if (dirName && dirName !== skillId) {
        candidateSkills.delete(skillId);
        const msg = `Skill directory name '${dirName}' does not match metadata.id '${skillId}'`;
        if (options.failFast) {
          throw new SkillValidationError(msg, skillId);
        }
        errors.push(msg);
      }
    }

    return new MarketingSkillEngine(options, candidateSkills, errors, warnings);
  }

  /**
   * Retrieves a single skill by ID from the in-memory registry
   */
  public getSkill(id: string): Readonly<MarketingSkill> | undefined {
    return this.#registry.get(id);
  }

  /**
   * Returns all registered skills as an immutable array
   */
  public getAllSkills(): readonly Readonly<MarketingSkill>[] {
    const skills = Array.from(this.#registry.values());
    skills.sort((a, b) => a.metadata.id.localeCompare(b.metadata.id));
    return Object.freeze(skills);
  }

  /**
   * Synchronously looks up skills relevant to the given agent task.
   * Performs zero filesystem or network I/O.
   *
   * 1. If explicit valid task.context.metadata.skillIds are provided, returns only those skills.
   * 2. If explicit IDs are absent, returns skills matching task.taskType, plus wildcard '*' skills.
   * 3. Rejects invalid explicit IDs according to schema conventions (throws SkillValidationError).
   */
  public getSkillsForTask(
    task: AgentTask,
    options?: GetSkillsOptions
  ): readonly Readonly<MarketingSkill>[] {
    const rawSkillIds = task.context?.metadata?.['skillIds'];

    // 1. Explicit skill IDs supplied
    if (rawSkillIds !== undefined && rawSkillIds !== null) {
      const parsed = SkillIdsMetadataSchema.safeParse(rawSkillIds);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0]?.message ?? 'Invalid skillIds';
        throw new SkillValidationError(`Invalid explicit task metadata skillIds: ${firstIssue}`);
      }
      const requestedIds = parsed.data;
      if (!requestedIds || requestedIds.length === 0) {
        return Object.freeze([]);
      }
      const matched: Readonly<MarketingSkill>[] = [];
      for (const id of requestedIds) {
        const skill = this.#registry.get(id);
        if (skill) {
          matched.push(skill);
        }
      }
      const limit = options?.limit !== undefined ? Math.max(0, options.limit) : undefined;
      const results = limit !== undefined ? matched.slice(0, limit) : matched;
      return Object.freeze(results);
    }

    // 2. Default matching by taskType + wildcard '*'
    const matched: Readonly<MarketingSkill>[] = [];
    for (const skill of this.#registry.values()) {
      if (
        skill.metadata.taskTypes.includes('*') ||
        skill.metadata.taskTypes.includes(task.taskType)
      ) {
        matched.push(skill);
      }
    }

    // Deterministic sorting by skill ID
    matched.sort((a, b) => a.metadata.id.localeCompare(b.metadata.id));

    const limit = options?.limit !== undefined ? Math.max(0, options.limit) : undefined;
    const results = limit !== undefined ? matched.slice(0, limit) : matched;
    return Object.freeze(results);
  }

  /**
   * Refreshes the skill discovery engine out-of-band by initializing a new snapshot.
   * If refresh succeeds, returns the new MarketingSkillEngine.
   * If refresh fails, throws an error and leaves this existing instance completely intact and usable.
   */
  public async refresh(): Promise<MarketingSkillEngine> {
    return MarketingSkillEngine.initialize(this.#options);
  }

  /**
   * Returns an immutable health snapshot of the skill engine
   */
  public getHealthStatus(): SkillEngineHealth {
    return Object.freeze({
      status: this.#errors.length > 0 ? ('degraded' as const) : ('healthy' as const),
      skillCount: this.#registry.size,
      errors: Object.freeze([...this.#errors]),
      warnings: Object.freeze([...this.#warnings]),
    });
  }
}
