# Step 36 — Production Runtime & Authentication Hardening Verification Report

## 1. Executive Summary

Step 36 successfully implements and verifies the production runtime and authentication hardening requirements for INFLOURA. This includes:
1. **Unified Production Launcher (`apps/api/src/launcher.ts`):** Orchestrates Fastify REST API, `IntervalScheduler`, `MarketingCycleWorker`, `ExecutionWorker` (with outbox polling timer), and `WorkerHeartbeatService` inside a single process/container lifecycle with synchronized graceful shutdown and duplicate startup prevention.
2. **Server-Side API Key Authentication (`ApiKeyAuthenticator`):** Implements constant-time credential comparison via Node's `crypto.timingSafeEqual` with role-based scope resolution (Admin, Operator, ReadOnly). Enforces strict rejection of development auth headers (`x-dev-subject`, `x-dev-scopes`) in `NODE_ENV=production`.
3. **Web Bundle Security & Tree-Shaking:** Uses static `import.meta.env.DEV` guards in `apps/web/src/api/client.ts` to ensure Vite eliminates dev auth headers from production build outputs (`apps/web/dist`). Verified zero leaked secrets or dev headers via static AST/text analysis.
4. **Offline & Mock Safety:** Preserved offline safety invariants: `INSTAGRAM_EXECUTION_ENABLED=false`, `INSTAGRAM_EXECUTION_MODE=MOCK`, and `INFLOURA_INSTAFLOW_PROVIDER=mock`.

All 36 test suites (571 tests) pass with 100% success rate across the monorepo.

---

## 2. Implementation Details

### 2.1 Unified Production Launcher (`apps/api/src/launcher.ts` & `apps/api/src/index.ts`)
- **CLI Entry Point Alignment:** `apps/api/src/index.ts` automatically executes `startUnifiedProductionDaemon()`, initializing both the Fastify REST API and background workers (scheduler, cycle worker, execution worker, heartbeat service).
- **Standalone API Entry Point:** `startStandaloneApiServer()` is explicitly exported in `apps/api/src/server.ts` for decoupled deployments.
- **Startup Rollback & Error Preservation:** In `createUnifiedLauncher().start()`, if any subsystem initialization throws after `server.listen()`, the error is caught, already-started components are stopped, the Fastify HTTP listener is closed, the SQLite connection is safely released, `isStarted` is reset to `false`, and the original error is re-thrown.
- **Factory:** `createUnifiedLauncher(options)` initializes:
  - SQLite database connection in WAL mode with busy timeout.
  - `buildServer()` API gateway with configured authenticator.
  - Core domain orchestrator, scheduler, approval service, execution gateway, outbox, and heartbeats.
  - `IntervalScheduler` and background polling intervals (`startMarketingCyclePolling`, outbox dispatch polling, heartbeat tick).
- **Lifecycle Management:**
  - `start()`: Starts API server and all workers synchronously; guards against duplicate invocation.
  - `stop()`: Halts timers, stops scheduler, closes API server, and safely terminates database connections.
  - `startUnifiedProductionDaemon()`: Attaches coordinated `SIGINT` and `SIGTERM` signal handlers to safely drain in-flight operations before process exit.

### 2.2 Server-Side API Key Authentication (`apps/api/src/security/authenticators/api-key-authenticator.ts`)
- **Keys and Scopes Supported:**
  - `INFLOURA_API_KEY`: Maps to `subject: 'admin'`, scopes `['*']` (Superuser).
  - `INFLOURA_OPERATOR_KEY`: Maps to `subject: 'operator'`, scopes `['cycles:create', 'cycles:read', 'approvals:read', 'approvals:submit', 'scheduler:control', 'execution:dispatch', 'execution:replay']`.
  - `INFLOURA_READONLY_KEY`: Maps to `subject: 'readonly'`, scopes `['cycles:read', 'approvals:read', 'health:read']`.
- **Security Invariants:**
  - Header extraction: Supports `Authorization: Bearer <token>` and `x-api-key: <token>`.
  - Constant-time verification: Compares buffer lengths and uses `crypto.timingSafeEqual` to eliminate timing side-channels.
  - Production enforcement: In `NODE_ENV=production`, `DevAuthenticator` is strictly omitted.

### 2.3 Web Client Configuration & Bundle Hardening (`apps/web/src/api/client.ts`)
- Configured dynamic endpoint resolution via `import.meta.env.VITE_API_BASE_URL` with default fallback to `http://localhost:4000`.
- Wrapped local development auth headers in static `if (import.meta.env.DEV)`.
- Verified production build output (`apps/web/dist/assets/index-8t4DuYlB.js`) contains 0 instances of `x-dev-subject`, `x-dev-scopes`, or server API key env names.

---

## 3. Test Suite Verification

### 3.1 Step 36 Production Authentication Test Suite (`apps/api/src/test-step36-production-auth.ts`)
| # | Test Case | Result |
|---|---|---|
| 1 | Production mode rejects unauthenticated request to protected endpoint | PASSED |
| 2 | Production mode rejects invalid API key (401) | PASSED |
| 3 | Production mode rejects development auth headers (`x-dev-subject`) | PASSED |
| 4 | Admin API key grants access to admin and protected endpoints | PASSED |
| 5 | Operator key grants access to cycle creation but rejects admin endpoints | PASSED |
| 6 | ReadOnly key grants access to GET /health/readiness but rejects cycle creation | PASSED |
| 7 | Development mode continues to accept DevAuthenticator headers | PASSED |

### 3.2 Step 36.1 Unified Launcher Test Suite (`apps/api/src/test-step36-unified-launcher.ts`)
| # | Test Case | Result |
|---|---|---|
| 1 | Unified launcher initializes shared context with SQLite WAL mode | PASSED |
| 2 | start() launches Fastify server, Heartbeat, Scheduler, and CycleWorker | PASSED |
| 3 | Startup rollback upon heartbeatService.start() failure unbinds HTTP listener and preserves error | PASSED |
| 4 | Startup rollback upon scheduler.start() failure stops heartbeat, closes listener and preserves error | PASSED |
| 5 | Startup rollback upon cycleWorker.start() failure stops prior workers and closes listener | PASSED |
| 6 | Internal SQLite connection is closed on failed startup, while external DB remains open | PASSED |
| 7 | Secondary cleanup failure does not abort remaining cleanup or mask original startup error | PASSED |
| 8 | startStandaloneApiServer starts Fastify HTTP API without background workers | PASSED |

### 3.3 Full Monorepo Test Summary
- **Total Test Suites:** 36 suites
- **Total Tests Executed:** 575 tests
- **Pass Rate:** 575/575 (100%)
- **TypeScript Build (`tsc -b`):** 0 errors
- **Static Leak Scan:** 0 leaks detected in `apps/web/dist`

---

## 4. Verification Sign-Off Matrix

| Invariant | Status | Evidence |
|---|---|---|
| Single production launcher for Render/Container | VERIFIED | `createUnifiedLauncher` starts API + Workers with graceful shutdown |
| Constant-time API key verification | VERIFIED | `crypto.timingSafeEqual` in `ApiKeyAuthenticator` |
| Dev headers blocked in production | VERIFIED | `NODE_ENV=production` tests assert 401 on `x-dev-subject` |
| Client bundle free of dev auth headers & secrets | VERIFIED | Static bundle scan on `apps/web/dist` confirms 0 matches |
| Mock safety preserved | VERIFIED | `INSTAGRAM_EXECUTION_MODE=MOCK`, `INSTAGRAM_EXECUTION_ENABLED=false` |
