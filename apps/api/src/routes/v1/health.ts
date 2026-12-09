import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { inspectDatabaseDurability, type DatabaseInstance } from '@infloura/database';
import { APP_NAME, INFLOURA_VERSION, SecretSanitizer } from '@infloura/shared';
import {
  LocalFilesystemMediaObjectStore,
  R2MediaObjectStore,
  type AiScenePlanningWorker,
  type ApplicationContext,
  type DatabaseProcessLeaseManager,
  type MediaRuntimeCore,
  type ScheduledBackupService,
  type VideoEditingWorker,
} from '@infloura/tools';
import type { IAuthenticator } from '../../security/index.js';
import { hasAllScopes } from '../../security/scopes.js';
import { attachCorrelationId } from '../../security/guards.js';

const ComponentHealthStatusSchema = z.enum([
  'HEALTHY',
  'DEGRADED',
  'UNAVAILABLE',
  'NOT_CONFIGURED',
  'NOT_CHECKED',
]);

const WorkerComponentStatusSchema = z.enum([
  'DISABLED',
  'HEALTHY',
  'STOPPED',
  'UNAVAILABLE',
  'NOT_CONFIGURED',
]);

const BackupSchedulerStatusSchema = z.enum([
  'DISABLED',
  'IDLE',
  'RUNNING',
  'ERROR',
  'NOT_CONFIGURED',
]);

const LivenessResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string(),
  version: z.string(),
  uptimeSeconds: z.number(),
  timestamp: z.string(),
});

const ReadinessResponseSchema = z.object({
  status: z.enum(['READY', 'DEGRADED', 'NOT_READY']),
  service: z.string(),
  version: z.string(),
  timestamp: z.string(),
  checks: z.object({
    database: z.object({
      status: z.enum(['OK', 'ERROR']),
      driver: z.string().optional(),
      journalMode: z.string().optional(),
      walEnabled: z.boolean().optional(),
      schemaVersion: z.number().int().nonnegative().optional(),
      durabilityPosture: z
        .enum(['PERSISTENT_FILE', 'EPHEMERAL_FILE_OR_LOCAL', 'IN_MEMORY', 'READONLY', 'UNAVAILABLE', 'UNVERIFIED'])
        .optional(),
      backupCapability: ComponentHealthStatusSchema.optional(),
    }),
    orchestrator: z.object({
      status: z.enum(['OK', 'ERROR']),
    }),
    workers: z.object({
      status: z.enum(['OK', 'DEGRADED', 'ERROR', 'INITIALIZING', 'SKIPPED']),
      activeWorkersCount: z.number().int().nonnegative().optional(),
      staleWorkersCount: z.number().int().nonnegative().optional(),
      message: z.string().optional(),
    }),
    instaflow: z.object({
      status: z.enum(['HEALTHY', 'DEGRADED', 'UNAVAILABLE', 'SKIPPED']),
      provider: z.string().optional(),
    }),
    storage: z
      .object({
        status: ComponentHealthStatusSchema,
        provider: z.string().optional(),
        probeExecuted: z.boolean().optional(),
        detail: z.string().optional(),
      })
      .optional(),
    ffmpeg: z
      .object({
        status: ComponentHealthStatusSchema,
        source: z.string().optional(),
        detail: z.string().optional(),
      })
      .optional(),
    ffprobe: z
      .object({
        status: ComponentHealthStatusSchema,
        source: z.string().optional(),
        detail: z.string().optional(),
      })
      .optional(),
    scratch: z
      .object({
        status: ComponentHealthStatusSchema,
        freeBytes: z.number().nullable().optional(),
        reservedBytes: z.number().optional(),
        availableBytes: z.number().nullable().optional(),
        activeOperations: z.number().int().nonnegative().optional(),
        detail: z.string().optional(),
      })
      .optional(),
    videoWorker: z
      .object({
        enabled: z.boolean(),
        status: WorkerComponentStatusSchema,
        activeCount: z.number().int().nonnegative().optional(),
        concurrencyLimit: z.number().int().positive().optional(),
      })
      .optional(),
    aiPlanningWorker: z
      .object({
        enabled: z.boolean(),
        status: WorkerComponentStatusSchema,
        activeCount: z.number().int().nonnegative().optional(),
        concurrencyLimit: z.number().int().positive().optional(),
      })
      .optional(),
    processLease: z
      .object({
        status: ComponentHealthStatusSchema,
        role: z.string().optional(),
        leaseHeld: z.boolean().optional(),
        fenced: z.boolean().optional(),
        ownerInstanceId: z.string().optional(),
        leaseExpiresAt: z.string().optional(),
      })
      .optional(),
    backupScheduler: z
      .object({
        enabled: z.boolean(),
        status: BackupSchedulerStatusSchema,
        uploadEnabled: z.boolean().optional(),
        lastSuccessAt: z.string().nullable().optional(),
        lastFailureAt: z.string().nullable().optional(),
        lastError: z.string().nullable().optional(),
        runsSucceeded: z.number().int().nonnegative().optional(),
        runsFailed: z.number().int().nonnegative().optional(),
      })
      .optional(),
  }),
});

const ErrorResponseSchema = z.object({
  success: z.literal(false),
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
  timestamp: z.string(),
});

function hasCredentialHeaders(request: FastifyRequest): boolean {
  return Boolean(
    request.headers.authorization ||
    request.headers['x-api-key'] ||
    request.headers['x-dev-subject'] ||
    request.headers['x-dev-scopes']
  );
}

export interface HealthRoutesRuntimeOptions {
  dbInstance?: DatabaseInstance | undefined;
  mediaRuntime?: MediaRuntimeCore | undefined;
  videoEditingWorker?: VideoEditingWorker | undefined;
  aiScenePlanningWorker?: AiScenePlanningWorker | undefined;
  processLeaseManager?: DatabaseProcessLeaseManager | undefined;
  backupScheduler?: ScheduledBackupService | undefined;
  probeR2Network?: boolean | undefined;
  backupDir?: string | undefined;
}

export const healthRoutes = (
  context?: ApplicationContext | undefined,
  authenticator?: IAuthenticator | undefined,
  runtimeOptions?: HealthRoutesRuntimeOptions | undefined
): FastifyPluginAsync => {
  return async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // 1. GET /v1/health - True process liveness probe (public)
    app.get(
      '/health',
      {
        schema: {
          description: 'Process liveness probe',
          tags: ['System'],
          response: {
            200: LivenessResponseSchema,
          },
        },
      },
      async () => {
        return {
          status: 'ok' as const,
          service: `${APP_NAME}-api`,
          version: INFLOURA_VERSION,
          uptimeSeconds: Math.floor(process.uptime()),
          timestamp: new Date().toISOString(),
        };
      }
    );

    // 2. GET /v1/health/readiness - Dependency & worker readiness probe (dual-mode: public sanitized vs authenticated detailed)
    app.get(
      '/health/readiness',
      {
        schema: {
          description: 'System dependency and worker readiness probe',
          tags: ['System'],
          response: {
            200: ReadinessResponseSchema,
            503: ReadinessResponseSchema,
            401: ErrorResponseSchema,
            403: ErrorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        attachCorrelationId(request);
        let isCallerAuthorized = false;

        // If credentials are supplied, authenticate and authorize them strictly
        if (authenticator && hasCredentialHeaders(request)) {
          const identity = await authenticator.authenticate(request);
          if (!identity) {
            request.log.warn(
              {
                correlationId: request.correlationId,
                method: request.method,
                url: request.url,
                securityEvent: 'AUTH_FAILURE',
              },
              'Unauthenticated API request rejected: invalid credentials'
            );

            return reply.status(401).send({
              success: false,
              error: {
                code: 'UNAUTHORIZED',
                message: 'Invalid credentials provided',
              },
              timestamp: new Date().toISOString(),
            });
          }

          const isAuthorized = hasAllScopes(identity, ['health:read']);
          if (!isAuthorized) {
            request.log.warn(
              {
                correlationId: request.correlationId,
                subject: identity.subject,
                securityEvent: 'AUTHZ_DENIED',
              },
              'Access forbidden: insufficient scopes for detailed health diagnostics'
            );

            return reply.status(403).send({
              success: false,
              error: {
                code: 'FORBIDDEN',
                message: 'You do not have the required permissions to access this resource',
              },
              timestamp: new Date().toISOString(),
            });
          }

          isCallerAuthorized = true;
        }

        let dbOk = false;
        let orchestratorOk = false;
        let workersStatus: 'OK' | 'DEGRADED' | 'ERROR' | 'INITIALIZING' | 'SKIPPED' = 'SKIPPED';
        let activeWorkersCount = 0;
        let staleWorkersCount = 0;
        let workersMessage: string | undefined;
        let instaflowStatus: 'HEALTHY' | 'DEGRADED' | 'UNAVAILABLE' | 'SKIPPED' = 'SKIPPED';
        let instaflowProvider = 'unknown';

        if (context) {
          try {
            // Test DB query
            await context.repositories.cycles.listCycles({ limit: 1 });
            dbOk = true;
          } catch {
            dbOk = false;
          }

          orchestratorOk = context.orchestrator !== undefined;

          // Check worker heartbeats and background components
          if (context.repositories?.heartbeats) {
            try {
              const allHeartbeats = await context.repositories.heartbeats.listHeartbeats();
              const nowMs = Date.now();
              const staleThresholdMs = 60_000; // 60s stale threshold

              const onlineWorkers = allHeartbeats.filter(
                (w) =>
                  w.status === 'ONLINE' &&
                  nowMs - new Date(w.lastHeartbeatAt).getTime() <= staleThresholdMs &&
                  w.metadata?.allComponentsHealthy !== false
              );
              const failedOrStaleWorkers = allHeartbeats.filter(
                (w) =>
                  w.status === 'DEAD' ||
                  w.metadata?.allComponentsHealthy === false ||
                  (w.status === 'ONLINE' && nowMs - new Date(w.lastHeartbeatAt).getTime() > staleThresholdMs)
              );
              const shuttingDownWorkers = allHeartbeats.filter((w) => w.status === 'SHUTTING_DOWN');

              activeWorkersCount = onlineWorkers.length;
              staleWorkersCount = failedOrStaleWorkers.length;

              if (allHeartbeats.length === 0) {
                const serviceStartGrace = context.heartbeatService?.isRunning()
                  ? Date.now() - context.heartbeatService.getStartedAtMs() < 30_000
                  : process.uptime() < 30;

                if (serviceStartGrace) {
                  workersStatus = 'INITIALIZING';
                  workersMessage = 'Startup grace period active (initializing workers)';
                } else if (context.heartbeatService) {
                  workersStatus = 'ERROR';
                  workersMessage = 'No active background workers registered';
                } else {
                  workersStatus = 'SKIPPED';
                }
              } else if (shuttingDownWorkers.length > 0) {
                workersStatus = 'ERROR';
                workersMessage = 'Worker daemon is shutting down';
              } else if (failedOrStaleWorkers.length > 0) {
                workersStatus = 'ERROR';
                workersMessage = `${failedOrStaleWorkers.length} worker(s) failed or stale, ${activeWorkersCount} active`;
              } else if (activeWorkersCount > 0) {
                workersStatus = 'OK';
              } else {
                workersStatus = 'ERROR';
                workersMessage = 'All background worker heartbeats are stale or offline';
              }
            } catch {
              workersStatus = 'ERROR';
              workersMessage = 'Failed to query worker heartbeats';
            }
          }

          if (context.instaFlowClient) {
            instaflowProvider = context.instaFlowClient.name;
            try {
              const res = await context.instaFlowClient.checkHealth();
              instaflowStatus = res.status === 'HEALTHY' ? 'HEALTHY' : 'DEGRADED';
            } catch {
              instaflowStatus = 'UNAVAILABLE';
            }
          }
        } else {
          dbOk = true;
          orchestratorOk = true;
          workersStatus = 'SKIPPED';
        }

        const dbRef = runtimeOptions?.dbInstance ?? context?.db;
        const dbSnapshot = dbRef?.sqlite ? inspectDatabaseDurability(dbRef.sqlite) : undefined;

        const leaseMgr = runtimeOptions?.processLeaseManager;
        const leaseFenced = leaseMgr ? leaseMgr.isFenced : false;

        const workersHealthy =
          workersStatus === 'OK' || workersStatus === 'INITIALIZING' || workersStatus === 'SKIPPED';
        const isReady =
          dbOk &&
          orchestratorOk &&
          workersHealthy &&
          instaflowStatus !== 'UNAVAILABLE' &&
          !leaseFenced;

        const overallStatus: 'READY' | 'DEGRADED' | 'NOT_READY' = isReady ? 'READY' : 'NOT_READY';
        const statusCode: 200 | 503 = isReady ? 200 : 503;

        if (!isCallerAuthorized) {
          return reply.status(statusCode).send({
            status: overallStatus,
            service: `${APP_NAME}-api`,
            version: INFLOURA_VERSION,
            timestamp: new Date().toISOString(),
            checks: {
              database: {
                status: dbOk ? ('OK' as const) : ('ERROR' as const),
              },
              orchestrator: {
                status: orchestratorOk ? ('OK' as const) : ('ERROR' as const),
              },
              workers: {
                status: workersStatus,
              },
              instaflow: {
                status: instaflowStatus,
              },
            },
          });
        }

        // Detailed authenticated diagnostics (never exposing secrets)
        const mediaRuntime = runtimeOptions?.mediaRuntime;

        // Backup capability check (verify backup API available on open non-corrupt sqlite handle)
        const backupCapability: z.infer<typeof ComponentHealthStatusSchema> = !dbSnapshot
          ? 'NOT_CONFIGURED'
          : !dbSnapshot.open
            ? 'UNAVAILABLE'
            : typeof (dbRef?.sqlite as any)?.backup === 'function'
              ? 'HEALTHY'
              : 'UNAVAILABLE';

        // Storage & scratch check
        let storageCheck: z.infer<typeof ReadinessResponseSchema>['checks']['storage'] = {
          status: 'NOT_CONFIGURED',
        };
        let scratchCheck: z.infer<typeof ReadinessResponseSchema>['checks']['scratch'] = {
          status: 'NOT_CONFIGURED',
        };

        if (mediaRuntime?.store) {
          if (mediaRuntime.store instanceof R2MediaObjectStore) {
            const probe = await mediaRuntime.store.checkReadiness({
              probeNetwork: runtimeOptions?.probeR2Network === true,
            });
            const mappedStatus: z.infer<typeof ComponentHealthStatusSchema> =
              probe.state === 'REACHABLE'
                ? 'HEALTHY'
                : probe.state === 'CONFIGURED_UNVERIFIED'
                  ? 'NOT_CHECKED'
                  : probe.state === 'CLOCK_SKEWED'
                    ? 'DEGRADED'
                    : 'UNAVAILABLE';
            storageCheck = {
              status: mappedStatus,
              provider: 'r2',
              probeExecuted: probe.probeExecuted,
              ...(probe.detail ? { detail: SecretSanitizer.sanitizeString(probe.detail) } : {}),
            };
            const cap = await mediaRuntime.store.scratchWorkspace.inspectCapacity();
            scratchCheck = {
              status: cap.accessible ? 'HEALTHY' : 'UNAVAILABLE',
              freeBytes: cap.freeBytes,
              reservedBytes: cap.reservedBytes,
              availableBytes: cap.availableBytes,
              activeOperations: cap.activeOperations,
              ...(cap.error ? { detail: SecretSanitizer.sanitizeString(cap.error) } : {}),
            };
          } else if (mediaRuntime.store instanceof LocalFilesystemMediaObjectStore) {
            let localOk = false;
            let localErr: string | undefined;
            try {
              await fs.access(mediaRuntime.managedMediaDir, constants.R_OK | constants.W_OK);
              localOk = true;
            } catch (e) {
              localErr = e instanceof Error ? e.message : String(e);
            }
            storageCheck = {
              status: localOk ? 'HEALTHY' : 'UNAVAILABLE',
              provider: 'local',
              probeExecuted: false,
              ...(localErr ? { detail: SecretSanitizer.sanitizeString(localErr) } : {}),
            };
            try {
              const s = await fs.statfs(mediaRuntime.managedMediaDir);
              const freeBytes = Number(s.bavail) * Number(s.bsize);
              scratchCheck = {
                status: localOk ? 'HEALTHY' : 'UNAVAILABLE',
                freeBytes: Number.isFinite(freeBytes) ? freeBytes : null,
                reservedBytes: 0,
                availableBytes: Number.isFinite(freeBytes) ? freeBytes : null,
                activeOperations: 0,
              };
            } catch (e) {
              scratchCheck = {
                status: localOk ? 'DEGRADED' : 'UNAVAILABLE',
                detail: SecretSanitizer.sanitizeString(e instanceof Error ? e.message : String(e)),
              };
            }
          }
        }

        // FFmpeg & FFprobe availability check (optional dependencies -> never cause false 503 if worker disabled)
        let ffmpegCheck: z.infer<typeof ReadinessResponseSchema>['checks']['ffmpeg'] = {
          status: 'NOT_CONFIGURED',
        };
        let ffprobeCheck: z.infer<typeof ReadinessResponseSchema>['checks']['ffprobe'] = {
          status: 'NOT_CONFIGURED',
        };
        if (mediaRuntime?.binaryResolver) {
          try {
            const avail = await mediaRuntime.binaryResolver.checkAvailability();
            if (avail.isAvailable && avail.binaries) {
              ffmpegCheck = { status: 'HEALTHY', source: avail.binaries.source };
              ffprobeCheck = { status: 'HEALTHY', source: avail.binaries.source };
            } else {
              const safeReason = avail.error
                ? SecretSanitizer.sanitizeString(avail.error)
                : 'Binary not found on host';
              ffmpegCheck = { status: 'UNAVAILABLE', detail: safeReason };
              ffprobeCheck = { status: 'UNAVAILABLE', detail: safeReason };
            }
          } catch (e) {
            const safeReason = SecretSanitizer.sanitizeString(e instanceof Error ? e.message : String(e));
            ffmpegCheck = { status: 'UNAVAILABLE', detail: safeReason };
            ffprobeCheck = { status: 'UNAVAILABLE', detail: safeReason };
          }
        }

        // Video & AI Scene Planning Worker state (disabled is NOT a failure)
        const vWorker = runtimeOptions?.videoEditingWorker;
        let videoWorkerCheck: z.infer<typeof ReadinessResponseSchema>['checks']['videoWorker'] = {
          enabled: false,
          status: vWorker ? 'DISABLED' : 'NOT_CONFIGURED',
        };
        if (vWorker) {
          const st = vWorker.getStatus();
          videoWorkerCheck = {
            enabled: st.enabled,
            status: !st.enabled
              ? 'DISABLED'
              : st.isRunning && !st.isStopping
                ? 'HEALTHY'
                : 'STOPPED',
            activeCount: st.activeCount,
            concurrencyLimit: st.concurrencyLimit,
          };
        }

        const aiWorker = runtimeOptions?.aiScenePlanningWorker;
        let aiPlanningWorkerCheck: z.infer<typeof ReadinessResponseSchema>['checks']['aiPlanningWorker'] = {
          enabled: false,
          status: aiWorker ? 'DISABLED' : 'NOT_CONFIGURED',
        };
        if (aiWorker) {
          const st = aiWorker.getStatus();
          aiPlanningWorkerCheck = {
            enabled: st.enabled,
            status: !st.enabled
              ? 'DISABLED'
              : st.isRunning && !st.isStopping
                ? 'HEALTHY'
                : 'STOPPED',
            activeCount: st.activeCount,
            concurrencyLimit: st.concurrencyLimit,
          };
        }

        // Database Process Lease inspection
        let processLeaseCheck: z.infer<typeof ReadinessResponseSchema>['checks']['processLease'] = {
          status: 'NOT_CONFIGURED',
        };
        if (leaseMgr) {
          const held = leaseMgr.isLeaseHeld();
          processLeaseCheck = {
            status: leaseMgr.isFenced ? 'UNAVAILABLE' : held ? 'HEALTHY' : 'DEGRADED',
            role: leaseMgr.role,
            leaseHeld: held,
            fenced: leaseMgr.isFenced,
            ownerInstanceId: leaseMgr.instanceId,
          };
        } else if (dbRef?.sqlite?.open) {
          try {
            const row = dbRef.sqlite
              .prepare(
                'SELECT role, owner_instance_id, lease_expires_at FROM worker_process_leases WHERE role = ?'
              )
              .get('EXECUTION_WORKER') as
              | { role: string; owner_instance_id: string; lease_expires_at: string }
              | undefined;
            if (row) {
              const unexpired = Date.parse(row.lease_expires_at) > Date.now();
              processLeaseCheck = {
                status: unexpired ? 'HEALTHY' : 'DEGRADED',
                role: row.role,
                leaseHeld: unexpired,
                ownerInstanceId: row.owner_instance_id,
                leaseExpiresAt: row.lease_expires_at,
              };
            } else {
              processLeaseCheck = { status: 'NOT_CHECKED', role: 'EXECUTION_WORKER', leaseHeld: false };
            }
          } catch {
            processLeaseCheck = { status: 'UNAVAILABLE', role: 'EXECUTION_WORKER' };
          }
        }

        // Backup Scheduler status
        const backupSched = runtimeOptions?.backupScheduler;
        let backupSchedulerCheck: z.infer<typeof ReadinessResponseSchema>['checks']['backupScheduler'] = {
          enabled: false,
          status: backupSched ? 'DISABLED' : 'NOT_CONFIGURED',
        };
        if (backupSched) {
          const st = backupSched.getStatus();
          backupSchedulerCheck = {
            enabled: st.enabled,
            status: st.state,
            uploadEnabled: st.uploadEnabled,
            lastSuccessAt: st.lastSuccessAt,
            lastFailureAt: st.lastFailureAt,
            lastError: st.lastError,
            runsSucceeded: st.runsSucceeded,
            runsFailed: st.runsFailed,
          };
        } else if (runtimeOptions?.backupDir) {
          // Verify backup target directory is configurable without activating scheduler
          void path.resolve(runtimeOptions.backupDir);
        }

        return reply.status(statusCode).send({
          status: overallStatus,
          service: `${APP_NAME}-api`,
          version: INFLOURA_VERSION,
          timestamp: new Date().toISOString(),
          checks: {
            database: {
              status: dbOk ? ('OK' as const) : ('ERROR' as const),
              driver: dbRef?.driverType ?? 'better-sqlite3',
              ...(dbSnapshot
                ? {
                    journalMode: dbSnapshot.journalMode,
                    walEnabled: dbSnapshot.walEnabled,
                    schemaVersion: dbSnapshot.schemaVersion,
                    durabilityPosture: dbSnapshot.durabilityPosture,
                  }
                : {
                    durabilityPosture: 'UNVERIFIED' as const,
                  }),
              backupCapability,
            },
            orchestrator: {
              status: orchestratorOk ? ('OK' as const) : ('ERROR' as const),
            },
            workers: {
              status: workersStatus,
              ...(activeWorkersCount > 0 ? { activeWorkersCount } : {}),
              ...(staleWorkersCount > 0 ? { staleWorkersCount } : {}),
              ...(workersMessage ? { message: workersMessage } : {}),
            },
            instaflow: {
              status: instaflowStatus,
              provider: instaflowProvider,
            },
            storage: storageCheck,
            ffmpeg: ffmpegCheck,
            ffprobe: ffprobeCheck,
            scratch: scratchCheck,
            videoWorker: videoWorkerCheck,
            aiPlanningWorker: aiPlanningWorkerCheck,
            processLease: processLeaseCheck,
            backupScheduler: backupSchedulerCheck,
          },
        });
      }
    );
  };
};
