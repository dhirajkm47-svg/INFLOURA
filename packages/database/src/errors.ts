import Database from 'better-sqlite3';

/**
 * Database Layer Domain Errors for Cycles, Stages, and Fencing
 */

export class CycleRepositoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CycleRepositoryError';
  }
}

export class CycleNotFoundError extends CycleRepositoryError {
  constructor(message: string) {
    super(message);
    this.name = 'CycleNotFoundError';
  }
}

export class StageNotFoundError extends CycleRepositoryError {
  constructor(message: string) {
    super(message);
    this.name = 'StageNotFoundError';
  }
}

export class InvalidCycleStateTransitionError extends CycleRepositoryError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidCycleStateTransitionError';
  }
}

export class CycleStreamEpochMismatchError extends CycleRepositoryError {
  constructor(message: string) {
    super(message);
    this.name = 'CycleStreamEpochMismatchError';
  }
}

export class CycleStateMutationFencedError extends CycleRepositoryError {
  constructor(message: string) {
    super(message);
    this.name = 'CycleStateMutationFencedError';
  }
}

export class StageMutationFencedError extends CycleRepositoryError {
  constructor(message: string) {
    super(message);
    this.name = 'StageMutationFencedError';
  }
}

/**
 * Step 70 Unit 5.2: Outbox Domain Errors for Claim, Mutation, and Fencing
 */
export class OutboxRepositoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OutboxRepositoryError';
  }
}

export class OutboxEventNotFoundError extends OutboxRepositoryError {
  constructor(message: string) {
    super(message);
    this.name = 'OutboxEventNotFoundError';
  }
}

export class OutboxClaimFencedError extends OutboxRepositoryError {
  constructor(message: string) {
    super(message);
    this.name = 'OutboxClaimFencedError';
  }
}

export class OutboxMutationFencedError extends OutboxRepositoryError {
  constructor(message: string) {
    super(message);
    this.name = 'OutboxMutationFencedError';
  }
}

export class OutboxIllegalDispatchResetError extends OutboxRepositoryError {
  public readonly code = 'ERR_ILLEGAL_DISPATCH_RESET';

  constructor(message: string) {
    super(message);
    this.name = 'OutboxIllegalDispatchResetError';
  }
}

export class OutboxLateSuccessSupersededError extends OutboxRepositoryError {
  public readonly outboxEventId: string;
  public readonly claimToken: string;
  public readonly claimEpoch: number;
  public readonly externalReferenceId?: string | undefined;
  public readonly orphanedReceiptId?: string | undefined;

  constructor(
    message: string,
    details: {
      outboxEventId: string;
      claimToken: string;
      claimEpoch: number;
      externalReferenceId?: string | undefined;
      orphanedReceiptId?: string | undefined;
    }
  ) {
    super(message);
    this.name = 'OutboxLateSuccessSupersededError';
    this.outboxEventId = details.outboxEventId;
    this.claimToken = details.claimToken;
    this.claimEpoch = details.claimEpoch;
    this.externalReferenceId = details.externalReferenceId;
    this.orphanedReceiptId = details.orphanedReceiptId;
  }
}

/**
 * Hermes Unit 2: Brand & Audience Memory Errors
 */
export class BrandMemoryRepositoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BrandMemoryRepositoryError';
  }
}

export class BrandNotFoundError extends BrandMemoryRepositoryError {
  constructor(id: string) {
    super(`Brand profile with ID "${id}" was not found.`);
    this.name = 'BrandNotFoundError';
  }
}

export class CannotDeleteDefaultBrandError extends BrandMemoryRepositoryError {
  constructor(id: string) {
    super(`Cannot delete brand profile "${id}" because it is currently designated as the active default brand.`);
    this.name = 'CannotDeleteDefaultBrandError';
  }
}

export class AudiencePersonaNotFoundError extends BrandMemoryRepositoryError {
  constructor(id: string) {
    super(`Audience persona with ID "${id}" was not found.`);
    this.name = 'AudiencePersonaNotFoundError';
  }
}

/**
 * Step 5D Phase 2: Social Integration Concurrency & Error Classification
 */
export class ConcurrentMutationConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConcurrentMutationConflictError';
  }
}

// 1. Private immutable frozen lookup map for approved SQLite error codes
// Uses a frozen plain-object dictionary to guarantee true runtime immutability (blocking Object.freeze(Set) flaws)
const APPROVED_SQLITE_ERROR_CODES_MAP: Readonly<Record<string, true>> = Object.freeze({
  SQLITE_BUSY: true,
  SQLITE_BUSY_RECOVERY: true,
  SQLITE_BUSY_SNAPSHOT: true,
  SQLITE_LOCKED: true,
  SQLITE_LOCKED_SHAREDCACHE: true,
  SQLITE_CONSTRAINT: true,
  SQLITE_CONSTRAINT_UNIQUE: true,
  SQLITE_CONSTRAINT_PRIMARYKEY: true,
  SQLITE_CONSTRAINT_FOREIGNKEY: true,
  SQLITE_CORRUPT: true,
  SQLITE_CORRUPT_VTAB: true,
  SQLITE_READONLY: true,
  SQLITE_READONLY_RECOVERY: true,
  SQLITE_CANTOPEN: true,
  SQLITE_IOERR: true,
  SQLITE_FULL: true,
});

// 2. Exported immutable frozen array for introspection/testing (mutation blocked by Object.freeze)
export const APPROVED_SQLITE_ERROR_CODES: readonly string[] = Object.freeze([
  'SQLITE_BUSY',
  'SQLITE_BUSY_RECOVERY',
  'SQLITE_BUSY_SNAPSHOT',
  'SQLITE_LOCKED',
  'SQLITE_LOCKED_SHAREDCACHE',
  'SQLITE_CONSTRAINT',
  'SQLITE_CONSTRAINT_UNIQUE',
  'SQLITE_CONSTRAINT_PRIMARYKEY',
  'SQLITE_CONSTRAINT_FOREIGNKEY',
  'SQLITE_CORRUPT',
  'SQLITE_CORRUPT_VTAB',
  'SQLITE_READONLY',
  'SQLITE_READONLY_RECOVERY',
  'SQLITE_CANTOPEN',
  'SQLITE_IOERR',
  'SQLITE_FULL',
]);

/**
 * Pure immutable membership predicate.
 * Consumers cannot modify the underlying dictionary.
 */
export function isApprovedSqliteErrorCode(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(APPROVED_SQLITE_ERROR_CODES_MAP, code);
}

/**
 * Maps database error codes strictly against the private approved SQLite lookup map.
 * Unknown, missing, or non-string codes map deterministically to 'DATABASE_ERROR'.
 */
export function mapSafeDatabaseErrorCode(err: unknown): string {
  if (
    err instanceof Database.SqliteError &&
    typeof err.code === 'string' &&
    isApprovedSqliteErrorCode(err.code)
  ) {
    return err.code;
  }
  return 'DATABASE_ERROR';
}

/**
 * Deterministically classifies errors using robust prototype instanceof checks
 * against known internal and driver classes, rather than relying on mutable Error.name.
 * 
 * Invariants:
 * 1. Never relies on mutable err.name strings (spoofed { name: 'SqliteError' } maps safely to InternalError).
 * 2. Spoofed, custom, or unrecognized Error subclasses map strictly to 'InternalError'.
 * 3. Non-Error thrown values map strictly to 'UnknownError'.
 * 4. Never leaks raw messages, stack traces, URLs, or payloads into logs.
 */
export function mapSafeErrorClassification(err: unknown): string {
  // 1. Driver SQLite Error (verified via Database.SqliteError prototype inside @infloura/database)
  if (err instanceof Database.SqliteError) {
    return 'DatabaseError';
  }

  // 2. Known domain / repository errors from @infloura/database
  if (
    err instanceof CycleRepositoryError ||
    err instanceof OutboxRepositoryError ||
    err instanceof BrandMemoryRepositoryError ||
    err instanceof ConcurrentMutationConflictError
  ) {
    return 'DomainRepositoryError';
  }

  // 3. Known standard runtime errors verified via prototypes, NOT mutable name strings
  if (err instanceof TypeError) {
    return 'TypeError';
  }
  if (err instanceof RangeError) {
    return 'RangeError';
  }

  // 4. Any other Error instance (unknown, custom, or spoofed Error.name) maps to fixed generic classification
  if (err instanceof Error) {
    return 'InternalError';
  }

  // 5. Non-Error values (strings, numbers, null, plain objects)
  return 'UnknownError';
}


