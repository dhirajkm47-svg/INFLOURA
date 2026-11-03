# INFLOURA — Technical Requirements Document (TRD)

**Document Version:** 1.0.0  
**Status:** Approved Specification  
**Target Milestone:** V1 Launch (₹0 Initial Software/Infrastructure Cost)  

---

## 1. System Architecture & Monorepo Topology

INFLOURA is structured as a TypeScript monorepo managed via `pnpm` workspaces with strict TypeScript project references.

```
infloura/
├── apps/
│   ├── web/                    # React + Vite frontend SPA (Approval UI & Dashboard)
│   └── api/                    # Node.js + TypeScript REST & Agent Orchestration API
├── packages/
│   ├── agent-runtime/          # Abstract Agent Engine & Adapter Interfaces
│   ├── database/               # SQLite Client, Repositories & Migrations
│   ├── schemas/                # Shared Zod Schemas & Domain TypeScript Types
│   ├── tools/                  # Tool Registry, Sandboxing & External Adapters
│   └── shared/                 # Common Constants, Errors, & Utility Functions
├── docs/                       # Architectural & Product Documentation
├── tests/
│   ├── unit/                   # Package-level unit tests
│   ├── integration/            # Multi-package & API integration tests
│   └── evaluations/            # Deterministic LLM prompt & tool evaluations
├── .env.example
├── .gitignore
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── tsconfig.json
└── README.md
```

### 1.1 Dependency Hierarchy Rules
1. `packages/shared` has no internal workspace dependencies.
2. `packages/schemas` depends only on `packages/shared`.
3. `packages/database`, `packages/tools`, and `packages/agent-runtime` depend on `packages/schemas` and `packages/shared`.
4. `apps/api` depends on all packages.
5. `apps/web` depends on `packages/schemas` and `packages/shared`.
6. Apps never depend directly on each other.

---

## 2. Runtime & Application Architecture

### 2.1 Frontend Architecture (`apps/web`)
- **Framework**: React 18+ with Vite as the build tool.
- **Language**: Strict TypeScript.
- **Routing**: Client-side lightweight routing (`react-router` or lightweight hash/history router).
- **State & Data Fetching**: Standard React hooks with optimistic updates for approval state transitions.
- **Live Streams**: Server-Sent Events (SSE) from `apps/api` for real-time agent thought streams and background execution progress.
- **Zero Cloud Hosting Cost**: Local dev server during development; distributable as static single-bundle assets served by the Node.js API or local static server.

### 2.2 Backend Architecture (`apps/api`)
- **Runtime**: Node.js (v20+ LTS / v24) with native ES Modules.
- **Framework**: Fast, lightweight HTTP server (e.g., Express or Fastify) in TypeScript.
- **Validation**: Strict boundary validation on all inputs and outputs using Zod schemas from `@infloura/schemas`.
- **Execution Model**: Non-blocking event loop with dedicated background worker ticks for the scheduler and agent runtime.

---

## 3. Storage Architecture (V1 ₹0 Cost Tier)

### 3.1 SQLite Database Architecture
- **Engine**: SQLite 3 with Write-Ahead Logging (`PRAGMA journal_mode = WAL;`) and synchronous normal (`PRAGMA synchronous = NORMAL;`).
- **Driver**: High-performance local native binding (e.g. `better-sqlite3`).
- **Concurrency & Locking**:
  - WAL mode allows concurrent readers while a single writer operates.
  - Transactions are kept short ($\le 50\text{ms}$) to prevent database lock contention during background agent runs.
- **Repository Pattern Abstraction**:
  - Business logic interacts solely with repository interfaces (`ITrendRepository`, `IOpportunityRepository`, `IContentDraftRepository`, `IApprovalRepository`, `IMemoryRepository`).
  - No raw SQL is scattered in business handlers, ensuring straightforward future migration to PostgreSQL.

### 3.2 Local Filesystem Storage Architecture
- **Location**: `.infloura/storage/` in the user workspace (configured via environment variable `STORAGE_DIR`).
- **Hierarchy**:
  ```
  .infloura/storage/
  ├── media/
  │   ├── images/
  │   └── videos/
  ├── cache/
  │   └── scrapes/
  └── exports/
  ```
- **Content-Addressed Storage**: Files are saved using their SHA-256 hash as the primary filename (`{hash}.{ext}`) to guarantee deduplication and data integrity.

---

## 4. Agent Runtime Abstraction & Hermes Isolation

### 4.1 Runtime Decoupling Contract
INFLOURA does not bind its business logic directly to Hermes, LangChain, or any specific AI framework. All agent activities pass through the `AgentRuntimeInterface`:

```typescript
export interface IAgentRuntime {
  initialize(config: AgentRuntimeConfig): Promise<void>;
  executeTurn(context: AgentContext, prompt: string): Promise<AgentExecutionResult>;
  registerTool(tool: ITool): void;
  streamExecution(context: AgentContext, prompt: string): AsyncIterable<AgentStreamChunk>;
}
```

### 4.2 Hermes Adapter Strategy
- Hermes (or any external agent CLI/SDK) is encapsulated within an adapter implementation (`HermesAgentAdapter`) in `packages/agent-runtime`.
- If Hermes is utilized:
  - It communicates via structured stdio/subprocess or local HTTP socket.
  - Hermes internal data formats are mapped strictly to `@infloura/schemas` domain types at the adapter boundary.
  - If Hermes is unavailable, a standard fallback LLM runner (e.g., direct OpenAI/Anthropic/Local-Ollama API driver) can fulfill the same `IAgentRuntime` contract with zero changes to the rest of the system.

### 4.3 Single Primary Agent Paradigm (V1)
- V1 strictly enforces a **single primary agent coordinator** equipped with specialized skills/tools rather than an autonomous multi-agent swarm.
- This prevents race conditions, reduces token consumption by $>60\%$, and provides clear determinism for debugging and approval auditing.

---

## 5. Tool Registry & Skill Execution Architecture (`packages/tools`)

### 5.1 Tool Definition Interface
Every tool exposed to the agent must implement the standard `ITool` interface:

```typescript
export type ToolSafetyTier = 'READ_ONLY' | 'INTERNAL_MUTATION' | 'EXTERNAL_ACTION';

export interface ITool<TInput = unknown, TOutput = unknown> {
  name: string;
  description: string;
  safetyTier: ToolSafetyTier;
  inputSchema: ZodSchema<TInput>;
  execute(input: TInput, context: ToolExecutionContext): Promise<TOutput>;
}
```

### 5.2 Tool Sandboxing & Execution Safety
1. **Input Validation**: Tool parameters are parsed against the tool's Zod schema prior to execution.
2. **Timeout Envelopes**: Every tool call is wrapped in an `AbortController` with a configurable timeout (default 15s for network tools, 5s for local computations).
3. **Error Isolation**: Tool runtime exceptions are caught, formatted into structured diagnostic messages, and returned to the agent context without terminating the master process.
4. **Safety Enforcement**: Any tool designated with `safetyTier = 'EXTERNAL_ACTION'` is blocked by the runtime from direct execution; instead, it emits an `ApprovalRequest` record into the database.

---

## 6. Marketing Memory & Knowledge Architecture

### 6.1 Short-Term (Session) Context
- In-memory conversation and scratchpad state persisted during a single campaign planning run in the SQLite `agent_sessions` table.

### 6.2 Long-Term Marketing Memory
Persisted in dedicated SQLite tables:
1. `marketing_memory_brand_voice`: Rules, tone adjectives, taboo phrases, and formatting guidelines.
2. `marketing_memory_hook_performance`: Historical hook performance metrics (engagement rate, click rate, conversions) indexed by hook structure.
3. `marketing_memory_audience_insights`: Validated creator pain points, objections, and resonance signals.

---

## 7. Operational Pipelines & Scoring Models

### 7.1 Trend Ingestion & Scoring Pipeline
1. **Fetch**: Ingest raw feeds from configured sources (RSS, search queries, competitor feeds).
2. **Normalize**: Map raw items into canonical `RawSignal` schema.
3. **Deduplicate**: Compute text similarity hash and discard redundant signals.
4. **Score**: Calculate composite `TrendScore`:
   $$\text{TrendScore} = 0.40 \cdot \text{KeywordVelocity} + 0.35 \cdot \text{AudienceRelevance} + 0.25 \cdot \text{FreshnessDecay}$$

### 7.2 Opportunity Scoring Model
Signals surpassing a threshold ($\ge 0.65$) are converted into candidate `MarketingOpportunity` records:
$$\text{OpportunityScore} = 0.35 \cdot \text{Relevance} + 0.30 \cdot \text{InstaFlowAlignment} + 0.20 \cdot \text{ViralityPotential} + 0.15 \cdot \text{ExecutionFeasibility}$$

### 7.3 Content Generation Pipeline
1. **Plan**: Agent selects highest-ranked opportunity and retrieves relevant brand memory and high-performing hook templates.
2. **Draft**: Agent generates structured multi-part content (Hook, Body, Visual Suggestion, Call-to-Action, Hashtags).
3. **Validate**: System validates draft against brand voice constraints and length restrictions.
4. **Stage**: Save draft to `content_drafts` with status `PENDING_APPROVAL`.

---

## 8. Human Approval Engine (`packages/agent-runtime` & `apps/web`)

### 8.1 Action State Transitions

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> PENDING_APPROVAL: Submit for Review
    PENDING_APPROVAL --> APPROVED: User Approves
    PENDING_APPROVAL --> REJECTED: User Rejects
    PENDING_APPROVAL --> DRAFT: User Requests Changes
    APPROVED --> EXECUTING: Trigger Execution
    EXECUTING --> COMPLETED: Success
    EXECUTING --> FAILED: Execution Error
    FAILED --> PENDING_APPROVAL: Retry Review
```

### 8.2 Security Invariant
No tool or adapter may execute external network mutations without validating an active `approval_id` cryptographically bound to the specific draft payload hash.

---

## 9. InstaFlow Integration & Resilient API Boundary

### 9.1 Boundary Isolation
- INFLOURA communicates with InstaFlow solely through an authenticated REST interface (`InstaFlowClient`).
- **Zero Database Links**: No shared database credentials, foreign keys, or ORM models.

### 9.2 Durable Outbox Pattern
To guarantee offline autonomy and fault tolerance:
1. When INFLOURA needs to send data to InstaFlow (e.g., a campaign sync event), it writes an event to the local `instaflow_outbox` table in SQLite.
2. An asynchronous background dispatcher reads pending events from the outbox and attempts transmission with exponential backoff.
3. If InstaFlow is down, outbox events remain safely queued without disrupting INFLOURA’s ongoing research or drafting activities.

---

## 10. Scheduler & Background Workers

- Lightweight embedded scheduler (`node-cron` or local timer loop) executing within `apps/api`.
- Scheduled Jobs:
  - `TrendIngestionJob` (Runs every 4 hours).
  - `OpportunityScoringJob` (Runs after ingestion).
  - `OutboxDispatcherJob` (Runs every 60 seconds).
  - `AnalyticsIngestionJob` (Runs daily).

---

## 11. Security, Permissions, and Logging

1. **Local Secret Storage**: All API keys and secrets stored in local `.env` (never committed, validated via `@infloura/schemas`).
2. **Audit Trail**: Every human approval, rejection, and external execution is recorded in the immutable `audit_logs` SQLite table.
3. **Structured Logging**: JSON logging with trace IDs to correlate agent thoughts, tool calls, and user actions.

---

## 12. Testing & Evaluation Strategy

- **Unit Tests (`tests/unit`)**: Pure logic verification (schemas, scoring algorithms, repository queries).
- **Integration Tests (`tests/integration`)**: API endpoint tests, database transaction rollbacks, tool execution workflows.
- **Agent Evaluations (`tests/evaluations`)**: Deterministic prompt benchmarks using mock inputs to verify tool calling accuracy, brand voice adherence, and output schema compliance.

---

## 13. Cost Control & Token Budgeting Strategy

1. **₹0 Infrastructure Baseline**: Local Node.js server, local SQLite database, local filesystem storage.
2. **Tiered Model Routing**:
   - Lightweight/fast models (or local Ollama) for text filtering, classification, and deduplication.
   - High-capability models strictly for strategic campaign planning and final copy synthesis.
3. **Daily Token Cap**: Hard limit on LLM spend enforced at the `AgentRuntimeInterface` layer.

---

## 14. Future Migration Paths (V1 $\rightarrow$ V2)

```mermaid
flowchart LR
    subgraph V1["V1 (₹0 Local Tier)"]
        A1[SQLite WAL]
        B1[Local Filesystem Storage]
        C1[Single Agent Local Node.js]
    end

    subgraph V2["V2 (Cloud Scale Tier)"]
        A2[Managed PostgreSQL / Supabase]
        B2[Cloudflare R2 / AWS S3]
        C2[Distributed Worker Pool]
    end

    A1 -. Abstract Repository .-> A2
    B1 -. Content-Addressed Adapter .-> B2
    C1 -. Decoupled Runtime .-> C2
```

### 14.1 Database Migration (SQLite $\rightarrow$ PostgreSQL)
- Repositories implemented in `packages/database` use parameterized queries and standard SQL DDL compatible with PostgreSQL.
- Transitioning to PostgreSQL in V2 requires only swapping the connection driver and providing a PostgreSQL repository implementation; all domain services remain untouched.

### 14.2 Storage Migration (Local FS $\rightarrow$ S3 / R2)
- The media storage layer implements an `IStorageService` (`put`, `get`, `delete`, `getUrl`).
- Migrating to Cloudflare R2 or S3 requires creating an `S3StorageService` implementing the existing interface with zero changes to content generation logic.
