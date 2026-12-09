import path from 'node:path';
import dotenv from 'dotenv';
import {
  BackupRecoveryError,
  BackupRecoveryService,
  R2MediaObjectStore,
  createMediaObjectStoreFromConfig,
  sanitizeRecoveryDiagnostic,
} from '@infloura/tools';

dotenv.config();

interface ParsedArgs {
  command: string;
  flags: Map<string, string | boolean>;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const args = [...argv];
  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token === '--') {
      continue;
    }
    if (token === '-h' || token === '--help') {
      flags.set('help', true);
      continue;
    }
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx > 2) {
        const key = token.slice(2, eqIdx);
        const val = token.slice(eqIdx + 1);
        flags.set(key, val);
      } else {
        const key = token.slice(2);
        const next = args[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags.set(key, next);
          i++;
        } else {
          flags.set(key, true);
        }
      }
    } else {
      positionals.push(token);
    }
  }

  return {
    command: positionals[0] ?? (flags.get('help') ? 'help' : ''),
    flags,
  };
}

function getStringFlag(flags: Map<string, string | boolean>, name: string): string | undefined {
  const val = flags.get(name);
  if (typeof val === 'string') return val;
  return undefined;
}

function getIntFlag(flags: Map<string, string | boolean>, name: string): number | undefined {
  const raw = getStringFlag(flags, name);
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw.trim())) {
    throw new BackupRecoveryError('INVALID_SELECTION', `Flag "--${name}" must be a non-negative integer.`);
  }
  return Number(raw.trim());
}

function buildUsageText(): string {
  return [
    'Infloura Operator Database Backup Recovery CLI (Non-Destructive)',
    '',
    'Commands:',
    '  list      [--source local|r2|both] [--namespace <ns>] [--prefix <_system/db-backups/...>]',
    '            [--backup-dir <dir>] [--include-ineligible]',
    '  retrieve  --key <_system/db-backups/<ns>/<file>.sqlite> [--download-dir <dir>] [--max-bytes <n>]',
    '  verify    --backup <path/to/backup.sqlite> [--min-schema-version <n>] [--expected-schema-version <n>]',
    '  stage     --backup <path/to/backup.sqlite> --stage-dir <dir> --confirm-restore-intent',
    '            [--stage-id <id>] [--target-db <path>] [--min-schema-version <n>] [--expected-schema-version <n>]',
    '',
    'Safety Boundaries:',
    '  - Never automatically replaces or modifies the active SQLite database.',
    '  - Never silently overwrites existing backup downloads or staged restore artifacts.',
    '  - Requires explicit backup selection, verification (integrity_check + foreign_key_check),',
    '    and --confirm-restore-intent before staging.',
    '  - Checks active worker_process_leases when --target-db (or INFLOURA_DB_PATH) is present.',
  ].join('\n');
}

function hasR2EnvConfig(env: Record<string, string | undefined>): boolean {
  return Boolean(
    env.INFLOURA_MEDIA_STORAGE_PROVIDER === 'r2' ||
      env.INFLOURA_R2_BUCKET?.trim() ||
      env.INFLOURA_R2_ACCOUNT_ID?.trim() ||
      env.INFLOURA_R2_ENDPOINT?.trim()
  );
}

function createR2StoreFromEnv(env: Record<string, string | undefined>): R2MediaObjectStore {
  const created = createMediaObjectStoreFromConfig({
    provider: 'r2',
    r2: {
      accountId: env.INFLOURA_R2_ACCOUNT_ID,
      endpoint: env.INFLOURA_R2_ENDPOINT,
      bucket: env.INFLOURA_R2_BUCKET,
      accessKeyId: env.INFLOURA_R2_ACCESS_KEY_ID,
      secretAccessKey: env.INFLOURA_R2_SECRET_ACCESS_KEY,
      region: env.INFLOURA_R2_REGION,
      keyPrefix: env.INFLOURA_R2_KEY_PREFIX,
      scratchRootDir: env.INFLOURA_R2_SCRATCH_DIR,
    },
  });
  return created.store as R2MediaObjectStore;
}

export async function runDbRecoveryCli(
  argv: string[],
  deps?: {
    r2Store?: R2MediaObjectStore | undefined;
    env?: Record<string, string | undefined> | undefined;
    stdout?: ((line: string) => void) | undefined;
    stderr?: ((line: string) => void) | undefined;
  }
): Promise<number> {
  const env = deps?.env ?? process.env;
  const writeOut = deps?.stdout ?? ((s: string) => console.log(s));
  const writeErr = deps?.stderr ?? ((s: string) => console.error(s));

  let parsed: ParsedArgs;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    const code = err instanceof BackupRecoveryError ? err.code : 'INVALID_SELECTION';
    writeErr(JSON.stringify({ ok: false, error: { code, message: sanitizeRecoveryDiagnostic(err) } }));
    return 2;
  }

  if (!parsed.command || parsed.command === 'help' || parsed.flags.get('help') === true) {
    writeOut(buildUsageText());
    return parsed.command === 'help' || parsed.flags.get('help') === true ? 0 : 2;
  }

  const backupDir = getStringFlag(parsed.flags, 'backup-dir') ?? env.INFLOURA_DB_BACKUP_DIR ?? './.infloura/backups';

  try {
    switch (parsed.command) {
      case 'list': {
        const rawSource = getStringFlag(parsed.flags, 'source');
        if (rawSource && rawSource !== 'local' && rawSource !== 'r2' && rawSource !== 'both') {
          writeErr(
            JSON.stringify({
              ok: false,
              error: { code: 'INVALID_SELECTION', message: 'Flag "--source" must be one of: local, r2, both.' },
            })
          );
          return 2;
        }
        const source = (rawSource as 'local' | 'r2' | 'both' | undefined) ?? (deps?.r2Store || hasR2EnvConfig(env) ? 'both' : 'local');
        const needsR2 = source === 'r2' || source === 'both';
        const r2Store = needsR2 ? deps?.r2Store ?? createR2StoreFromEnv(env) : undefined;

        const recovery = new BackupRecoveryService({
          backupDir,
          r2Store,
        });
        const namespace = getStringFlag(parsed.flags, 'namespace') ?? (needsR2 && !getStringFlag(parsed.flags, 'prefix') ? env.INFLOURA_BACKUP_NAMESPACE : undefined);
        const prefix = getStringFlag(parsed.flags, 'prefix');
        const includeIneligible = parsed.flags.get('include-ineligible') === true;

        const res = await recovery.discoverBackups({
          source,
          namespace,
          prefix,
          includeIneligible,
        });
        writeOut(JSON.stringify({ ok: true, command: 'list', source, ...res }, null, 2));
        return 0;
      }

      case 'retrieve': {
        const backupKey = getStringFlag(parsed.flags, 'key');
        if (!backupKey) {
          writeErr(
            JSON.stringify({
              ok: false,
              error: { code: 'INVALID_SELECTION', message: 'Flag "--key <_system/db-backups/.../*.sqlite>" is required.' },
            })
          );
          return 2;
        }
        const downloadDir = getStringFlag(parsed.flags, 'download-dir') ?? backupDir;
        const maxBytes = getIntFlag(parsed.flags, 'max-bytes');
        const r2Store = deps?.r2Store ?? createR2StoreFromEnv(env);
        const recovery = new BackupRecoveryService({ backupDir, r2Store });

        const res = await recovery.retrieveSystemBackup({
          backupKey,
          downloadDir,
          maxBytes,
        });
        writeOut(JSON.stringify({ ok: true, command: 'retrieve', result: res }, null, 2));
        return 0;
      }

      case 'verify': {
        const backupPath = getStringFlag(parsed.flags, 'backup');
        if (!backupPath) {
          writeErr(
            JSON.stringify({
              ok: false,
              error: { code: 'INVALID_SELECTION', message: 'Flag "--backup <path>" is required.' },
            })
          );
          return 2;
        }
        const minExpectedSchemaVersion = getIntFlag(parsed.flags, 'min-schema-version');
        const expectedSchemaVersion = getIntFlag(parsed.flags, 'expected-schema-version');

        const recovery = new BackupRecoveryService({
          backupDir: path.dirname(path.resolve(backupPath)),
          ...(minExpectedSchemaVersion !== undefined ? { minExpectedSchemaVersion } : {}),
        });
        const res = await recovery.verifyLocalBackup({
          backupPath,
          minExpectedSchemaVersion,
          expectedSchemaVersion,
        });
        writeOut(JSON.stringify({ ok: true, command: 'verify', result: res }, null, 2));
        return 0;
      }

      case 'stage': {
        const backupPath = getStringFlag(parsed.flags, 'backup');
        const stageDir = getStringFlag(parsed.flags, 'stage-dir');
        const confirmRestoreIntent = parsed.flags.get('confirm-restore-intent') === true;

        if (!backupPath || !stageDir) {
          writeErr(
            JSON.stringify({
              ok: false,
              error: {
                code: 'INVALID_SELECTION',
                message: 'Flags "--backup <path>" and "--stage-dir <dir>" are required for staging.',
              },
            })
          );
          return 2;
        }

        const stageId = getStringFlag(parsed.flags, 'stage-id');
        const targetDbPath = getStringFlag(parsed.flags, 'target-db') ?? env.INFLOURA_DB_PATH;
        const minExpectedSchemaVersion = getIntFlag(parsed.flags, 'min-schema-version');
        const expectedSchemaVersion = getIntFlag(parsed.flags, 'expected-schema-version');

        const recovery = new BackupRecoveryService({
          backupDir: path.dirname(path.resolve(backupPath)),
          ...(minExpectedSchemaVersion !== undefined ? { minExpectedSchemaVersion } : {}),
        });

        const res = await recovery.stageBackupForRestore({
          backupPath,
          stageDir,
          confirmRestoreIntent,
          stageId,
          targetDbPath,
          minExpectedSchemaVersion,
          expectedSchemaVersion,
        });
        writeOut(JSON.stringify({ ok: true, command: 'stage', result: res }, null, 2));
        return 0;
      }

      default:
        writeErr(
          JSON.stringify({
            ok: false,
            error: {
              code: 'INVALID_SELECTION',
              message: `Unknown command "${parsed.command}". Run with --help for usage.`,
            },
          })
        );
        return 2;
    }
  } catch (err: unknown) {
    const code =
      err instanceof BackupRecoveryError
        ? err.code
        : err && typeof err === 'object' && 'name' in err && (err as { name: string }).name === 'R2ConfigurationError'
          ? 'STORAGE_ERROR'
          : 'RECOVERY_ERROR';
    writeErr(
      JSON.stringify(
        {
          ok: false,
          error: {
            code,
            message: sanitizeRecoveryDiagnostic(err),
          },
        },
        null,
        2
      )
    );
    return 1;
  }
}

if (
  process.argv[1]?.endsWith('db-recovery.ts') ||
  process.argv[1]?.endsWith('db-recovery.js')
) {
  runDbRecoveryCli(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(
        JSON.stringify({
          ok: false,
          error: { code: 'RECOVERY_FATAL', message: sanitizeRecoveryDiagnostic(err) },
        })
      );
      process.exit(1);
    });
}
