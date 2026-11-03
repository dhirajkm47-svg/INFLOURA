# INFLOURA — Step 8: Tool System & Tool Registry Implementation Plan

**Document Version:** 1.0.0  
**Status:** Approved Plan  
**Target Package:** `packages/tools`  
**Execution Mode:** PLAN-ONLY (No tools or dependencies implemented during this step)  

---

## 1. Executive Summary & Architectural Findings

### 1.1 Current Architecture Overview
INFLOURA has established a modular, framework-independent backend and runtime foundation:
1. **Domain Schemas (`packages/schemas`)**: Zod models and types for Trends, Signals, Opportunities, Drafts, Approvals, and Outbox events.
2. **Database & Repositories (`packages/database`)**: SQLite (via `better-sqlite3` WAL) encapsulated behind domain-specific repository interfaces (`ITrendRepository`, `IOpportunityRepository`, etc.).
3. **API & Security Foundation (`apps/api`)**: Fastify v5 with strict Zod validation, structured error envelopes, and pluggable identity/scope-based authentication (`IAuthenticator`, `requireAuth`).
4. **Agent Runtime Abstraction (`packages/agent-runtime`)**: Runtime-neutral contracts (`IAgentRuntime`, `AgentTask`, `AgentExecutionResult`) with deterministic error hierarchies and mock execution engines, keeping Hermes isolated as a future adapter.

### 1.2 The Tool Decoupling Mandate
The cognitive agent requires tools to perform research, score trends, generate drafts, and trigger actions. However:
> **The agent must NEVER be allowed to execute arbitrary functions, arbitrary shell commands, arbitrary HTTP endpoints, or unapproved external mutations merely because an LLM generated a tool call.**

All capabilities must pass through a strictly governed, permission-checked, schema-validated, and risk-classified **Tool System**.

```
┌──────────────────────────────────────────────────────────────────┐
│                   Agent Runtime (Hermes / LLM)                   │
│                Generates Tool Call { name, input }               │
└─────────────────────────────────┬────────────────────────────────┘
                                  │
                                  ▼
┌──────────────────────────────────────────────────────────────────┐
│                   Tool Registry & Tool Executor                  │
│  1. Check Tool Registration & Availability                       │
│  2. Validate Identity Scopes / Permissions                       │
│  3. Validate Input Payload against Zod Schema                    │
│  4. Evaluate Risk Level & Human Approval Gate (HITL)             │
│  5. Enforce Timeout & AbortSignal Cancellation                   │
└─────────────────────────────────┬────────────────────────────────┘
                                  │
                                  ▼
┌──────────────────────────────────────────────────────────────────┐
│                 Deterministic Tool Implementation                │
│       (Web Scraper, Trend Calculator, Draft Formatter, Outbox)   │
└──────────────────────────────────────────────────────────────────┘
```

---

## 2. Core Principles & Dependency Direction

1. **Explicit Registration Only**: An agent can only invoke tools explicitly registered in the `IToolRegistry`. Invocation of any unregistered function name is immediately rejected.
2. **Strict Schema Gateways**: Every tool defines input and output contracts using Zod. Unvalidated or malformed arguments never reach the execution logic.
3. **Inversion of Control & Isolation**: Tools receive only their required dependencies (e.g. `IWebScraperClient`, `ITrendRepository`) through constructor injection. Tools never receive the entire server application or raw database connections.
4. **Human-in-the-Loop (HITL) Guardrails**: Any tool categorized as `HIGH_RISK_WRITE` or `EXTERNAL_ACTION` returns an `APPROVAL_REQUIRED` state with a deterministic SHA-256 payload hash before any side effect occurs.
5. **Zero Hermes / Fastify Coupling**: The core tool contracts depend strictly on standard TypeScript and `@infloura/schemas`. They do not import Hermes, Fastify, Drizzle, SQLite, or React.

```
Agent Runtime / Application
           │
           ▼
     packages/tools (Interfaces, Registry, Executor)
           │
           ▼
   Tool Implementations (Isolated atomic functions)
```

---

## 3. Tool Domain Types & Interface Contracts

All tool types will be defined under `packages/tools/src/types/` and `packages/tools/src/interfaces/`.

### 3.1 Tool Categories & Risk Taxonomy
```typescript
/**
 * Functional categories for tool classification and runtime discovery
 */
export type ToolCategory =
  | 'WEB_RESEARCH'
  | 'TREND_INTELLIGENCE'
  | 'INSTAFLOW_DATA'
  | 'ANALYTICS'
  | 'CONTENT_GENERATION'
  | 'CONTENT_STORAGE'
  | 'MARKETING_MEMORY'
  | 'PUBLISHING'
  | 'COMMUNICATIONS';

/**
 * Risk classification dictating execution safety and approval requirements
 */
export type ToolRiskLevel =
  | 'READ_ONLY'        // Idempotent data retrieval (web search, analytics read)
  | 'LOW_RISK_WRITE'   // Reversible internal data mutations (save draft, record metric)
  | 'HIGH_RISK_WRITE'  // High-impact internal mutations (delete data, state transitions)
  | 'EXTERNAL_ACTION'; // Outbound mutations (publish post, send message, API outbox)

/**
 * Availability status of a registered tool
 */
export type ToolAvailabilityStatus = 'AVAILABLE' | 'DISABLED' | 'UNAVAILABLE';
```

### 3.2 Tool Context Contract
```typescript
/**
 * Neutral identity representation passed into tool execution context
 */
export interface ToolSecurityIdentity {
  subject: string;
  scopes: string[]; // e.g. ['trends:read', 'content:write', '*']
  metadata?: Record<string, unknown> | undefined;
}

/**
 * Strongly typed execution context supplied to each tool invocation
 */
export interface ToolContext {
  executionId: string;
  taskId: string;
  correlationId: string;
  identity?: ToolSecurityIdentity | undefined;
  abortSignal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  metadata?: Record<string, unknown> | undefined;
}
```

### 3.3 Tool Definition Contract (`ITool`)
```typescript
import { z } from 'zod';

/**
 * Result of a single tool execution
 */
export interface ToolExecutionResult<TOutput = unknown> {
  toolName: string;
  executionId: string;
  status: 'SUCCEEDED' | 'FAILED' | 'APPROVAL_REQUIRED' | 'CANCELLED' | 'TIMEOUT';
  output?: TOutput | undefined;
  errorMessage?: string | undefined;
  pendingAction?: {
    actionType: string;
    targetPlatform?: string | undefined;
    payload: Record<string, unknown>;
    payloadHash: string;
    reasoning: string;
  } | undefined;
  durationMs: number;
  completedAt: string; // ISO 8601
}

/**
 * Neutral tool definition and execution contract
 */
export interface ITool<TInput = unknown, TOutput = unknown> {
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly category: ToolCategory;
  readonly riskLevel: ToolRiskLevel;
  readonly requiredScopes: string[];
  readonly requiresApproval: boolean;
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema?: z.ZodType<TOutput> | undefined;

  /**
   * Checks runtime availability (e.g. external network or service status)
   */
  checkAvailability(): Promise<ToolAvailabilityStatus>;

  /**
   * Executes the tool logic with validated input and context
   */
  execute(input: TInput, context: ToolContext): Promise<TOutput>;
}
```

---

## 4. Tool Registry & Tool Executor Architecture

### 4.1 `IToolRegistry`
```typescript
export interface ToolFilterCriteria {
  category?: ToolCategory | undefined;
  riskLevel?: ToolRiskLevel | undefined;
  requiresApproval?: boolean | undefined;
  status?: ToolAvailabilityStatus | undefined;
}

export interface ToolDiscoveryDescriptor {
  name: string;
  description: string;
  version: string;
  category: ToolCategory;
  riskLevel: ToolRiskLevel;
  requiredScopes: string[];
  requiresApproval: boolean;
  parametersJsonSchema: Record<string, unknown>;
}

export interface IToolRegistry {
  register(tool: ITool<any, any>): void;
  unregister(toolName: string): boolean;
  get(toolName: string): ITool<any, any> | undefined;
  has(toolName: string): boolean;
  list(filter?: ToolFilterCriteria): ITool<any, any>[];
  discover(filter?: ToolFilterCriteria): ToolDiscoveryDescriptor[];
  count(): number;
}
```

### 4.2 `IToolExecutor` & Invocation Lifecycle
The `ToolExecutor` is the central enforcement engine coordinating validation, authorization, risk analysis, and execution safety:

```typescript
export interface ToolExecutionRequest<TInput = unknown> {
  toolName: string;
  input: TInput;
  context: ToolContext;
}

export interface IToolExecutor {
  execute<TInput = unknown, TOutput = unknown>(
    request: ToolExecutionRequest<TInput>
  ): Promise<ToolExecutionResult<TOutput>>;
}
```

#### Execution Lifecycle Step-by-Step:
```
1. Resolve Tool: Look up `toolName` in `IToolRegistry`.
   └─► If not found ──► Throw `ToolNotFoundError` (status: FAILED).

2. Check Availability: Invoke `tool.checkAvailability()`.
   └─► If DISABLED/UNAVAILABLE ──► Throw `ToolUnavailableError`.

3. Scope Authorization: Verify `context.identity.scopes` satisfy `tool.requiredScopes`.
   └─► If missing scope ──► Throw `ToolPermissionDeniedError`.

4. Schema Validation: Parse `request.input` against `tool.inputSchema.safeParse()`.
   └─► If validation fails ──► Throw `ToolInputValidationError` with Zod issues.

5. Human Approval Check:
   └─► If `tool.requiresApproval === true` OR `tool.riskLevel === 'EXTERNAL_ACTION'`:
       - Compute SHA-256 `payloadHash` of validated input.
       - Return `ToolExecutionResult` with status: `APPROVAL_REQUIRED` and `pendingAction`.
       - DO NOT execute tool body.

6. Execution Sandbox with Cancellation & Timeout:
   - Monitor `context.abortSignal` (throw `ToolCancelledError` if triggered).
   - Set timer for `context.timeoutMs ?? defaultTimeout` (throw `ToolTimeoutError` if exceeded).
   - Await `tool.execute(validatedInput, context)`.

7. Output Validation:
   └─► If `tool.outputSchema` exists, validate output before returning.

8. Result Envelope: Return `ToolExecutionResult<TOutput>` with timing metrics and ISO timestamps.
```

---

## 5. Error Model & Safe Failure Handling

A specialized error hierarchy guarantees that errors are deterministic, classified with stable codes, and safe from credential leakage:

```
ToolError (Base Class)
 ├── ToolNotFoundError (Tool name not in registry)
 ├── ToolUnavailableError (Tool is currently disabled or unreachable)
 ├── ToolPermissionDeniedError (Context identity lacks required scopes)
 ├── ToolInputValidationError (Input failed Zod schema validation)
 ├── ToolOutputValidationError (Output failed Zod schema validation)
 ├── ToolTimeoutError (Tool execution exceeded timeoutMs)
 ├── ToolCancelledError (Tool execution was aborted via AbortSignal)
 └── ToolExecutionFailedError (Runtime error thrown inside tool handler)
```

### Security & Sanitization Rules for Errors:
- **No Secret Leakage**: Stack traces, environment variables, authorization headers, and raw connection strings are stripped from user-facing error messages.
- **Structured Error Codes**: Every error exposes a stable `code` (`TOOL_NOT_FOUND`, `PERMISSION_DENIED`, `INPUT_VALIDATION_ERROR`, etc.) for programmatic recovery.

---

## 6. Security & Threat Modeling

| Threat Vector | Mitigation Strategy in Tool Architecture |
| :--- | :--- |
| **Arbitrary Function Invocation** | Agent can only invoke tools explicitly registered in `IToolRegistry`. Unknown function names return `ToolNotFoundError`. |
| **Malformed / Poisoned Input** | Strict Zod runtime validation (`safeParse`) executes before the tool handler is called. Invalid payloads are rejected at the boundary. |
| **Privilege Escalation** | `ToolExecutor` checks `context.identity.scopes` against `tool.requiredScopes` before running any logic. |
| **Unapproved Outbound Actions** | `EXTERNAL_ACTION` and `HIGH_RISK_WRITE` tools halt execution and emit `APPROVAL_REQUIRED` envelopes with deterministic SHA-256 payload hashes. |
| **Infinite Execution / Hangs** | `ToolExecutor` enforces strict `timeoutMs` deadlines and responds to `AbortSignal` cancellation events. |
| **SSRF / Malicious Network Access** | Tools requiring network access receive specific, restricted HTTP clients with domain whitelisting, rather than generic `fetch` or shell tools. |
| **Secret / Credential Leakage** | Observability logs capture only `executionId`, `taskId`, `toolName`, `durationMs`, and status codes. Tool parameters containing credentials are never logged. |

---

## 7. Package Structure & File-by-File Implementation Plan

The `packages/tools/` directory will be structured with the smallest clean footprint:

```
packages/tools/
├── package.json
├── tsconfig.json
├── src/
│   ├── types/
│   │   ├── tool.types.ts            # ToolCategory, ToolRiskLevel, ToolAvailabilityStatus
│   │   ├── context.types.ts         # ToolContext, ToolSecurityIdentity
│   │   ├── result.types.ts          # ToolExecutionResult, ToolDiscoveryDescriptor
│   │   └── index.ts                 # Barrel export of types
│   ├── interfaces/
│   │   ├── tool.interface.ts        # ITool contract
│   │   ├── registry.interface.ts    # IToolRegistry contract
│   │   ├── executor.interface.ts    # IToolExecutor contract
│   │   └── index.ts                 # Barrel export of interfaces
│   ├── errors/
│   │   ├── tool-errors.ts           # ToolError hierarchy
│   │   └── index.ts                 # Barrel export of errors
│   ├── registry/
│   │   ├── in-memory-registry.ts    # Concrete IToolRegistry implementation
│   │   └── index.ts                 # Barrel export of registry
│   ├── executor/
│   │   ├── standard-tool-executor.ts# Concrete IToolExecutor implementation
│   │   └── index.ts                 # Barrel export of executor
│   ├── mock/
│   │   ├── mock-tools.ts            # Test tools (ReadOnly, Write, ApprovalRequired, Failing)
│   │   └── index.ts                 # Barrel export of mock tools
│   ├── test-tools.ts                # Comprehensive test suite for tool system
│   └── index.ts                     # Main package entrypoint
```

---

## 8. Testing & Verification Strategy

The tool system will be validated using an extensive test suite (`packages/tools/src/test-tools.ts`) verifying:

1. **Tool Registration & Lookup**: Registering tools, retrieving tools by name, rejecting duplicates, unregistering tools.
2. **Tool Discovery**: Querying tools filtered by category (`WEB_RESEARCH`), risk level (`READ_ONLY`), and approval requirement.
3. **Input Validation**: Verifying that valid payloads succeed and invalid payloads trigger `ToolInputValidationError` with detailed Zod issues.
4. **Scope Authorization**: Verifying that matching scopes allow execution and missing scopes throw `ToolPermissionDeniedError`.
5. **Human-in-the-Loop Boundary**: Verifying that high-risk tools return `APPROVAL_REQUIRED` with a valid SHA-256 `payloadHash` without executing tool logic.
6. **Cancellation Handling**: Triggering `AbortSignal` throws `ToolCancelledError`.
7. **Timeout Handling**: Long-running tool executions exceeding `timeoutMs` throw `ToolTimeoutError`.
8. **Unavailable Tool Handling**: Disabled or unavailable tools throw `ToolUnavailableError`.
9. **Execution Telemetry & Safety**: Result objects expose `executionId`, `durationMs`, and ISO timestamps with zero leaked credentials.
10. **Monorepo Compatibility**: Full `tsc -b` and full regression test execution across API, Security, Database, and Agent Runtime.

---

## 9. Dependency Impact Analysis

| Package | New Dependencies | Rationale |
| :--- | :--- | :--- |
| `packages/tools` | **0 new dependencies** | Uses existing Node.js built-ins (`crypto`), `@infloura/schemas` (Zod), and `@infloura/shared` |
| `packages/agent-runtime` | None | Unchanged |
| `packages/database` | None | Unchanged |
| `apps/api` | None | Unchanged |

---

## 10. Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| **Tool Execution Drift** | Different tools return inconsistent output formats. | `ITool` output validation ensures all results conform to declared Zod output schemas. |
| **Unbounded Resource Consumption** | Slow tools lock execution threads. | `ToolExecutor` wraps all tool executions with deadline timeouts and cancellation listeners. |
| **Accidental Side Effects** | Agent triggers real social posts or notifications during testing. | `ToolRiskLevel` and `requiresApproval` prevent direct execution of `EXTERNAL_ACTION` tools. |
| **Type Incompatibilities with Agent Runtime** | Tool definitions do not match runtime requirements. | `ToolDiscoveryDescriptor` exports clean JSON Schema representations for seamless translation to LLM function calling. |

---

## 11. Step-by-Step Implementation Sequence (For Step 8 Execution)

When the user instructs implementation of Step 8:
1. Create `packages/tools/src/types/` (`tool.types.ts`, `context.types.ts`, `result.types.ts`, `index.ts`).
2. Create `packages/tools/src/interfaces/` (`tool.interface.ts`, `registry.interface.ts`, `executor.interface.ts`, `index.ts`).
3. Create `packages/tools/src/errors/` (`tool-errors.ts`, `index.ts`).
4. Create `packages/tools/src/registry/` (`in-memory-registry.ts`, `index.ts`).
5. Create `packages/tools/src/executor/` (`standard-tool-executor.ts`, `index.ts`).
6. Create `packages/tools/src/mock/` (`mock-tools.ts`, `index.ts`).
7. Update `packages/tools/src/index.ts` to export all types, interfaces, errors, registry, executor, and mock tools.
8. Create `packages/tools/src/test-tools.ts` covering all execution, discovery, authorization, validation, and error scenarios.
9. Compile and type-check (`pnpm run build`, `pnpm run type-check`).
10. Execute `node packages/tools/dist/test-tools.js` and all existing monorepo regression suites.

---

## 12. Explicit Non-Goals for Step 8

- ❌ Do NOT implement actual external web scraping or browser automation.
- ❌ Do NOT connect to real InstaFlow APIs or databases.
- ❌ Do NOT implement social media publishing integrations.
- ❌ Do NOT install Hermes or connect external LLM providers.
- ❌ Do NOT modify existing Fastify routes, database schemas, or Step 6 security middleware.
- ❌ Do NOT modify the frontend application.
