# INFLOURA — API Surface & Application-Service Boundary (Step 23)

## 1. Overview & Architecture Boundary

Step 23 exposes a stable, versioned `/v1` HTTP API for INFLOURA built with **Fastify** and **TypeScript**.

The API is strictly a **thin transport layer**. It contains **zero business logic, zero direct database manipulation, and zero direct external integrations**.

```
[ Dashboard / External Clients ]
              │
              ▼  (HTTP / JSON, Correlation ID, Bearer / Dev Auth)
    Fastify API Layer (/v1/*)
    ├── Authentication & Scopes (requireAuth)
    ├── Input & Output Validation (Zod Type Provider)
    └── Centralized Error Handling & Domain HTTP Mapping
              │
              ▼ (Delegation via universal composition root)
    Application Context (createApplicationContext)
    ├── Marketing Orchestrator (Durable 11-stage cycle execution)
    ├── AnalyticsService (Telemetry ingestion, attribution, evaluation, learning)
    ├── OptimizationEngine (Policy resolution, proposal activation, rollbacks)
    ├── ApprovalService (Strict HITL enforcement, audit trail)
    └── IInstaFlowClient (Controlled, isolated InstaFlow integration)
              │
              ▼
    [ Database Repositories & Execution Outbox ]
```

---

## 2. Universal Application Composition Root

Both the Fastify API server (`apps/api`) and future Step 24 Background Workers share the exact same composition root:

```typescript
import { createApplicationContext } from '@infloura/tools';

const context = createApplicationContext({ dbInstance });
```

This guarantees:
- Identical domain service configuration across interactive API routes and asynchronous background workers.
- Complete isolation from transport frameworks.
- Deterministic dependency injection in automated tests.

---

## 3. Endpoints & Capabilities

### 3.1 Marketing Cycles (`/v1/cycles`)
- `POST /v1/cycles` (`cycles:write`): Create and start a durable marketing cycle. Supports idempotency keys, target scopes, and execution modes.
- `GET /v1/cycles` (`cycles:read`): Paginated listing of cycles with state and stage filtering.
- `GET /v1/cycles/:id` (`cycles:read`): Safe operator status and progress of a cycle.
- `GET /v1/cycles/:id/stages` (`cycles:read`): 11 checkpoint stages with status, attempt counters, and execution artifacts.
- `POST /v1/cycles/:id/pause` (`cycles:write`): Pause an active cycle.
- `POST /v1/cycles/:id/resume` (`cycles:write`): Resume a paused or waiting cycle.
- `POST /v1/cycles/:id/cancel` (`cycles:write`): Cancel an active cycle with audit reason.
- `POST /v1/cycles/:id/retry` (`cycles:write`): Retry a failed or waiting stage with bounded retries.

### 3.2 Analytics & Attribution (`/v1/analytics`)
- `GET /v1/analytics/observations` (`analytics:read`): Query raw and validated telemetry observations with full provenance.
- `GET /v1/analytics/attribution` (`analytics:read`): Query multi-touch and rule-based attribution records.
- `GET /v1/analytics/evaluations` (`analytics:read`): Query campaign performance evaluations against benchmarks.
- `GET /v1/analytics/learnings` (`analytics:read`): Query evidence-backed marketing learnings.

### 3.3 Autonomous Optimization (`/v1/optimization`)
- `GET /v1/optimization/proposals` (`optimization:read`): List optimization policy proposals.
- `GET /v1/optimization/proposals/:id` (`optimization:read`): Get proposal details and supporting evidence.
- `POST /v1/optimization/proposals/:id/approve` (`optimization:write`): Human operator approval of optimization proposal (strictly forbids agent self-approval).
- `POST /v1/optimization/proposals/:id/reject` (`optimization:write`): Rejection of policy proposal with feedback.
- `GET /v1/optimization/policies` (`optimization:read`): List active and versioned optimization policies.

### 3.4 Controlled InstaFlow Integration (`/v1/instaflow`)
- `GET /v1/instaflow/health` (`instaflow:read`): Probe upstream InstaFlow API health.
- `GET /v1/instaflow/product` (`instaflow:read`): Retrieve verified product facts and capabilities.
- `GET /v1/instaflow/metrics` (`instaflow:read`): Fetch real growth metrics from InstaFlow API.
- `GET /v1/instaflow/attribution` (`instaflow:read`): Fetch real attribution events from InstaFlow API.
- `POST /v1/instaflow/sync` (`instaflow:sync`): Trigger on-demand telemetry ingestion into `AnalyticsService`.

### 3.5 Health & Diagnostics Probes (`/v1/health`)
- `GET /v1/health` (Public): Fast, lightweight **liveness** probe returning process uptime and version.
- `GET /v1/health/readiness` (`health:read`): Deep **readiness** probe checking database connectivity, orchestrator readiness, and upstream dependency statuses.

---

## 4. Security & Governance Invariants

1. **Strict HITL Boundary**: Agents (`identity.isAgent === true`) are forbidden from approving drafts or optimization proposals. Any attempt immediately returns `403 Forbidden` (`FORBIDDEN_AGENT_SELF_APPROVAL`).
2. **Deterministic Error Translation**: Domain exceptions are mapped cleanly to standard HTTP status codes:
   - `NotFoundError` $\rightarrow$ `404 Not Found`
   - `InvalidCycleStateTransitionError`, `CycleLockedError` $\rightarrow$ `409 Conflict`
   - `LearningWithoutEvidenceError`, `InvalidMetricValueError` $\rightarrow$ `422 Unprocessable Entity`
   - `InstaFlowRateLimitedError` $\rightarrow$ `429 Too Many Requests` (with `Retry-After`)
   - `InstaFlowUnavailableError` $\rightarrow$ `503 Service Unavailable`
3. **No Direct Database Access for InstaFlow**: All InstaFlow communication routes strictly through the versioned API contract via `IInstaFlowClient`.
