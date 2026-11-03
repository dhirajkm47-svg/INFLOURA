# INFLOURA — Step 7: Agent Runtime Abstraction Implementation Plan

**Document Version:** 1.0.0  
**Status:** Approved Plan  
**Target Package:** `packages/agent-runtime`  
**Execution Mode:** PLAN-ONLY (No code or dependencies modified during this step)  

---

## 1. Executive Summary & Architectural Findings

### 1.1 Current Architecture Overview
INFLOURA is an autonomous AI Marketing Operating System built to scale InstaFlow while maintaining strict architectural boundaries, a ₹0 initial infrastructure cost, and a clean separation of concerns.

The current implementation across the monorepo includes:
1. **Domain Schemas (`packages/schemas`)**: Framework-independent Zod definitions for Signals, Trends, Opportunities, Content Drafts, Approvals, and Outbox events.
2. **Database Foundation (`packages/database`)**: SQLite engine powered by `better-sqlite3` with WAL mode and Drizzle ORM, completely hidden behind domain repository interfaces (`ITrendRepository`, `IOpportunityRepository`, etc.).
3. **API & Security Foundation (`apps/api`)**: Fastify v5 application enforcing type-safe routing, centralized error envelopes, and a pluggable identity/scope security boundary (`IAuthenticator`, `requireAuth`).

### 1.2 The Decoupling Mandate
The primary cognitive engine for INFLOURA in V1 is planned to use **Hermes** (Nous Research's agent framework). However, **Hermes must remain an implementation detail and never leak into INFLOURA's domain layer or core business logic**.

```
┌────────────────────────────────────────────────────────┐
│               INFLOURA Application Domain              │
│       (Campaigns, Trend Analysis, Draft Generation)    │
└───────────────────────────┬────────────────────────────┘
                            │ depends on interface
                            ▼
┌────────────────────────────────────────────────────────┐
│            IAgentRuntime (Abstract Contract)           │
│       (Neutral types, lifecycle, discovery, errors)    │
└───────────────────────────▲────────────────────────────┘
                            │ implements interface
                            │
┌───────────────────────────┴────────────────────────────┐
│                  Runtime Adapter Layer                 │
│  ┌──────────────────────┐    ┌──────────────────────┐  │
│  │    HermesAdapter     │    │   Fake/MockRuntime   │  │
│  │ (translates Hermes)  │    │ (isolated testing)   │  │
│  └──────────┬───────────┘    └──────────────────────┘  │
└─────────────┼──────────────────────────────────────────┘
              ▼
┌──────────────────────────┐
│   Hermes Agent Process   │
│ (External / CLI / IPC)   │
└──────────────────────────┘
```

---

## 2. Core Architectural Principles & Dependency Direction

1. **Inversion of Control**: The application and domain orchestrators depend exclusively on the `IAgentRuntime` abstraction. They never import, instantiate, or configure Hermes classes directly.
2. **Zero Hermes Types in Domain**: No Hermes CLI arguments, prompt structures, proprietary message formats, or internal execution states may appear in `packages/agent-runtime/src/types` or `packages/agent-runtime/src/interfaces`.
3. **Hermes Isolation Boundary**: When Hermes is later integrated, it will live inside an adapter class (`HermesAgentAdapter`) that maps INFLOURA's neutral domain tasks into Hermes-compatible commands or payloads, and translates Hermes outputs back into `AgentExecutionResult`.
4. **Deterministic & Testable**: The core package must be 100% testable using an in-memory `MockAgentRuntime` without requiring Python, LLM API keys, model downloads, or Hermes installations.
5. **Zero External Dependencies**: The abstraction layer requires zero third-party dependencies, relying only on TypeScript standard library and internal monorepo packages (`@infloura/schemas`, `@infloura/shared`, `@infloura/tools`).

---

## 3. Strict Domain Type & Interface Design

All runtime types will be strictly defined in `packages/agent-runtime/src/types/` and `packages/agent-runtime/src/interfaces/`.

### 3.1 Task & Context Types
```typescript
/**
 * Priority levels for agent task scheduling and execution
 */
export type AgentTaskPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';

/**
 * Standard tool definition exposed to an agent task
 */
export interface AgentToolDefinition {
  name: string;
  description: string;
  parametersSchema: Record<string, unknown>; // JSON Schema / Zod serialized schema
}

/**
 * Execution context provided alongside an agent task
 */
export interface AgentTaskContext {
  sessionId: string;
  campaignId?: string | undefined;
  traceId: string;
  availableTools?: AgentToolDefinition[] | undefined;
  systemPromptAddendum?: string | undefined;
  timeoutMs?: number | undefined;
  maxTurns?: number | undefined;
  tokenBudget?: number | undefined;
  temperature?: number | undefined;
  metadata?: Record<string, unknown> | undefined;
}

/**
 * The input unit of work requested from an agent runtime
 */
export interface AgentTask<TInput = unknown> {
  id: string;
  taskType: string; // e.g. 'TREND_SYNTHESIS', 'DRAFT_GENERATION', 'HOOK_EVALUATION'
  priority: AgentTaskPriority;
  input: TInput;
  context: AgentTaskContext;
  createdAt: string; // ISO 8601
}
```

### 3.2 Execution Result & Metadata Types
```typescript
/**
 * Execution outcome status
 */
export type AgentExecutionStatus =
  | 'SUCCESS'
  | 'APPROVAL_REQUIRED'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'MAX_TURNS_EXCEEDED'
  | 'FAILED';

/**
 * Structured tool call event during task execution
 */
export interface AgentToolExecutionEvent {
  toolCallId: string;
  toolName: string;
  inputPayload: Record<string, unknown>;
  outputPayload?: Record<string, unknown> | undefined;
  durationMs: number;
  status: 'SUCCESS' | 'ERROR';
  errorMessage?: string | undefined;
}

/**
 * Structured pending action requesting human approval (HITL boundary)
 */
export interface AgentPendingAction {
  actionType: string;
  targetPlatform?: string | undefined;
  payload: Record<string, unknown>;
  payloadHash: string;
  reasoning: string;
}

/**
 * Resource usage and telemetry metrics
 */
export interface AgentExecutionMetrics {
  totalTokensUsed?: number | undefined;
  promptTokens?: number | undefined;
  completionTokens?: number | undefined;
  turnsTaken: number;
  durationMs: number;
  toolExecutionsCount: number;
}

/**
 * Deterministic execution result envelope
 */
export interface AgentExecutionResult<TOutput = unknown> {
  taskId: string;
  executionId: string;
  runtimeName: string;
  runtimeVersion: string;
  status: AgentExecutionStatus;
  output?: TOutput | undefined;
  summary?: string | undefined;
  pendingActions?: AgentPendingAction[] | undefined;
  toolExecutions?: AgentToolExecutionEvent[] | undefined;
  metrics: AgentExecutionMetrics;
  startedAt: string; // ISO 8601
  completedAt: string; // ISO 8601
}
```

### 3.3 Capabilities & Health Models
```typescript
/**
 * Declarative capability flags supported by a specific runtime adapter
 */
export interface AgentRuntimeCapabilities {
  supportsToolCalling: boolean;
  supportsStructuredOutput: boolean;
  supportsStreaming: boolean;
  supportsCancellation: boolean;
  supportsScheduledExecution: boolean;
  supportsMediaGeneration: boolean;
  supportsBrowserAccess: boolean;
  supportsFileSystemAccess: boolean;
  maxContextTokens?: number | undefined;
  supportedModels: string[];
}

/**
 * Runtime health inspection report
 */
export interface AgentRuntimeHealth {
  status: 'HEALTHY' | 'DEGRADED' | 'UNAVAILABLE';
  runtimeName: string;
  version: string;
  adapterType: string;
  uptimeSeconds: number;
  lastCheckedAt: string; // ISO 8601
  message?: string | undefined;
}
```

### 3.4 The `IAgentRuntime` Contract
```typescript
export interface ExecutionOptions {
  abortSignal?: AbortSignal | undefined;
}

export interface IAgentRuntime {
  /**
   * Unique identifier name for this runtime adapter (e.g. 'hermes-adapter', 'mock-runtime')
   */
  readonly name: string;

  /**
   * Version of the runtime adapter
   */
  readonly version: string;

  /**
   * Returns the declarative capabilities of this runtime backend
   */
  getCapabilities(): AgentRuntimeCapabilities;

  /**
   * Inspects and returns current health and readiness status
   */
  checkHealth(): Promise<AgentRuntimeHealth>;

  /**
   * Executes an agent task to completion or terminal state
   */
  execute<TInput = unknown, TOutput = unknown>(
    task: AgentTask<TInput>,
    options?: ExecutionOptions
  ): Promise<AgentExecutionResult<TOutput>>;
}
```

---

## 4. Error Hierarchy & Classification

A robust error classification ensures that operational, timeout, and configuration issues are safely represented without exposing raw stack traces or API keys.

```
AgentRuntimeError (Base Class)
 ├── AgentRuntimeUnavailableError (503 equivalent - process down / uninitialized)
 ├── AgentExecutionTimeoutError (Task exceeded timeoutMs)
 ├── AgentExecutionCancelledError (AbortSignal triggered by caller)
 ├── AgentMalformedResponseError (Output could not be parsed into target schema)
 ├── AgentToolExecutionError (Tool execution failed inside agent turn)
 └── AgentMaxTurnsExceededError (Agent exceeded max conversation iterations)
```

### 4.1 Error Definitions
```typescript
export abstract class AgentRuntimeError extends Error {
  public abstract readonly code: string;
  public readonly timestamp: string = new Date().toISOString();

  constructor(
    message: string,
    public readonly taskId?: string | undefined,
    public readonly executionId?: string | undefined,
    public readonly isRetryable: boolean = false,
    public readonly originalError?: unknown
  ) {
    super(message);
    this.name = this.constructor.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
```

---

## 5. Hermes Adapter Boundary & Decoupling Strategy

### 5.1 The Translation Layer
When Hermes is connected in later stages, it will be contained in `HermesAgentAdapter` implementing `IAgentRuntime`:

```
INFLOURA AgentTask
      │
      ▼ (Translation)
HermesAgentAdapter
  - Maps `task.context.availableTools` to Hermes Tool specifications
  - Formats system prompts and guardrail constraints
  - Configures model parameters (temperature, token limits)
      │
      ▼ (Subprocess / Hermes CLI / HTTP / IPC)
Hermes Runtime Engine
      │
      ▼ (Translation back)
HermesAgentAdapter
  - Parses Hermes turn logs into `AgentToolExecutionEvent[]`
  - Extracts candidate actions into `AgentPendingAction[]`
  - Encapsulates token counts and latency into `AgentExecutionMetrics`
      │
      ▼
INFLOURA AgentExecutionResult
```

### 5.2 Decoupling Safeguards
- **No Python or Hermes Binaries in Core**: `packages/agent-runtime` does not invoke Python scripts or assume Hermes is installed on the host.
- **Configurable Communication**: The adapter interface allows Hermes to run via CLI subprocess, local REST sidecar, or remote socket without affecting the domain API.
- **Pure Dependency Inversion**: The core runtime package will only declare the `IAgentRuntime` interface and mock implementations. The future Hermes adapter will live either in a sub-module (`adapters/hermes/`) or a dedicated package (`@infloura/adapter-hermes`), ensuring zero runtime coupling.

---

## 6. Observability & Safe Logging Model

### 6.1 Telemetry Contract
Every execution generates structured metadata:
- `taskId`: Client/domain-assigned unique task identifier.
- `executionId`: Runtime-generated UUID for the specific attempt.
- `traceId`: Correlation ID propagated from the API / security layer.
- `runtimeName` & `runtimeVersion`: Adapter identification.
- `durationMs`: Total elapsed runtime.
- `metrics`: Turn counts, token usage, tool invocation counts.

### 6.2 Data Privacy & Sanitization Rules
1. **Never Log Sensitive Payloads by Default**: System prompts, raw signal contents, user credentials, and API tokens must never be written to stdout or logs.
2. **Deterministic Payload Hashes**: When generating actions requiring human approval (e.g., social drafts, outbox messages), payload hashes (`crypto.createHash('sha256')`) are logged rather than raw text.
3. **Structured Event Logs**: All log output must adhere to structured JSON key-value format containing `correlationId` and `taskId`.

---

## 7. Package Structure & File-by-File Implementation Plan

The `packages/agent-runtime/` directory will be structured with the smallest clean footprint:

```
packages/agent-runtime/
├── package.json
├── tsconfig.json
├── src/
│   ├── types/
│   │   ├── task.types.ts           # Task, priority, context, tool definitions
│   │   ├── result.types.ts         # ExecutionResult, status, metrics, actions
│   │   ├── capability.types.ts     # Capabilities and health models
│   │   └── index.ts                # Barrel export of all types
│   ├── interfaces/
│   │   ├── runtime.interface.ts    # IAgentRuntime and ExecutionOptions
│   │   └── index.ts                # Barrel export of interfaces
│   ├── errors/
│   │   ├── runtime-errors.ts       # Error hierarchy (Base, Timeout, Cancelled, etc.)
│   │   └── index.ts                # Barrel export of errors
│   ├── mock/
│   │   ├── mock-runtime.ts         # Configurable in-memory fake runtime for testing
│   │   └── index.ts                # Barrel export of mock runtime
│   ├── test-runtime.ts             # Complete test suite for runtime abstraction
│   └── index.ts                    # Main package entrypoint exporting all modules
```

---

## 8. Testing & Verification Strategy

The runtime abstraction will be validated using an extensive test suite (`packages/agent-runtime/src/test-runtime.ts`) verifying:

1. **Successful Execution**: Returns a valid `AgentExecutionResult` with deterministic timestamps, metrics, and outputs.
2. **Human-in-the-Loop Action Handling**: Properly populates `pendingActions` with payload hashes when human review is required.
3. **Cancellation Handling**: Verifies that triggering an `AbortSignal` immediately throws `AgentExecutionCancelledError`.
4. **Timeout Handling**: Verifies that exceeding `timeoutMs` throws `AgentExecutionTimeoutError`.
5. **Runtime Unavailable**: Verifies that attempting execution against a down runtime produces `AgentRuntimeUnavailableError`.
6. **Tool Execution Event Tracking**: Confirms that tool executions are recorded in `AgentToolExecutionEvent[]` without leaking tool secrets.
7. **Capability Discovery**: Validates declarative capability querying (`getCapabilities()`).
8. **Health Reporting**: Validates health check responses (`checkHealth()`).
9. **Monorepo Compatibility**: Confirms clean `tsc -b` and full workspace test suite execution.

---

## 9. Dependency Impact Analysis

| Package | New Dependencies | Impact |
| :--- | :--- | :--- |
| `packages/agent-runtime` | **0 new dependencies** | Uses Node.js built-ins (`crypto`), internal `@infloura/schemas`, and `@infloura/tools` |
| `packages/database` | None | Unchanged |
| `apps/api` | None | Unchanged |

---

## 10. Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| **Hermes API Drift** | Upstream changes in Hermes break INFLOURA. | INFLOURA's domain interacts only with `IAgentRuntime`. The adapter encapsulates all Hermes API changes in one isolated place. |
| **Long-running Task Blocking** | Unresponsive agent processes lock server threads. | Native support for `AbortSignal` and configurable `timeoutMs` in `AgentTaskContext`. |
| **Memory / Token Runaway** | Uncontrolled loops consume unbounded memory/budget. | Strict `maxTurns` and `tokenBudget` enforced in context and tracked in `AgentExecutionMetrics`. |
| **Sensitive Data Leakage** | Prompts or private brand data leak into logs. | Strict observability policy: only metadata, counts, durations, and payload hashes are logged. |

---

## 11. Step-by-Step Implementation Sequence (For Step 7 Execution)

When the user gives the instruction to implement Step 7, the following sequence will be followed:
1. Create `packages/agent-runtime/src/types/` (`task.types.ts`, `result.types.ts`, `capability.types.ts`, `index.ts`).
2. Create `packages/agent-runtime/src/interfaces/` (`runtime.interface.ts`, `index.ts`).
3. Create `packages/agent-runtime/src/errors/` (`runtime-errors.ts`, `index.ts`).
4. Create `packages/agent-runtime/src/mock/` (`mock-runtime.ts`, `index.ts`).
5. Update `packages/agent-runtime/src/index.ts` to export all runtime interfaces, types, errors, and mock runtime.
6. Create `packages/agent-runtime/src/test-runtime.ts` covering all execution scenarios.
7. Build and run type checks (`pnpm run build`, `pnpm run type-check`).
8. Execute `node packages/agent-runtime/dist/test-runtime.js` and all existing database, API, and security regression test suites.

---

## 12. Explicit Non-Goals for Step 7

- ❌ Do NOT install Hermes or Hermes Python dependencies.
- ❌ Do NOT implement `HermesAgentAdapter` yet (mock runtime is used for foundation validation).
- ❌ Do NOT integrate external LLM APIs (OpenAI, Anthropic, Ollama).
- ❌ Do NOT connect to InstaFlow.
- ❌ Do NOT modify existing Step 6 API security, database repositories, or routes.
- ❌ Do NOT build marketing campaign business workflows or frontend UI.
