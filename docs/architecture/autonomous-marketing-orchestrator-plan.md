# INFLOURA — Step 18: Autonomous Marketing Operating System / Orchestrator Architecture Plan

## 1. Executive Summary & Goals

### 1.1 Objective
Step 18 establishes the **Autonomous Marketing Operating System Orchestrator** for INFLOURA. Up through Step 17, INFLOURA possesses highly capable, tested, and hardened domain engines (Web Research, Trend Intelligence, Opportunity Engine, Content Strategy, Content Generation, Human-in-the-Loop Approval, Outbox Execution Gateway, Analytics & Learning, and Autonomous Optimization). 

Step 18 introduces the **durable, deterministic, restartable coordination layer** that operates the end-to-end marketing lifecycle without duplicating domain logic or compromising server-authoritative safety boundaries:

```
Schedule / Trigger
       ↓
Stage 1: RESEARCH (Web Research Tool)
       ↓
Stage 2: TREND_ANALYSIS (Trend Intelligence Engine)
       ↓
Stage 3: OPPORTUNITY_ANALYSIS (Marketing Opportunity Engine + Scoped Policy)
       ↓
Stage 4: CONTENT_STRATEGY (Content Strategy Engine + Strategy Rules)
       ↓
Stage 5: CONTENT_GENERATION (Content Generation Engine)
       ↓
Stage 6: VALIDATION (Schema & Brand Safety Checks)
       ↓
Stage 7: HUMAN_APPROVAL (Step 14 Server-Authoritative HITL Gate)
       ↓
Stage 8: EXECUTION (Step 15 Durable Outbox & Execution Gateway)
       ↓
Stage 9: MEASUREMENT (Step 16 Delayed Observation Ingestion & Metric Computation)
       ↓
Stage 10: LEARNING (Step 16 Performance Evaluation & Learning Extraction)
       ↓
Stage 11: OPTIMIZATION (Step 17 Proposal Generation & Policy HITL Review)
       ↓
Updated Policy / Next Cycle
```

### 1.2 Goals
- **Durable Coordination**: Model the marketing loop as a stateful, restartable workflow capable of surviving crashes, server restarts, and long human-in-the-loop approval pauses.
- **Strict Domain Boundary Preservation**: The Orchestrator strictly routes inputs/outputs between existing domain interfaces (`IResearchService`, `ITrendIntelligence`, `IOpportunityEngine`, `IContentStrategyEngine`, `IContentGenerationService`, `IApprovalService`, `IExecutionGateway`, `IAnalyticsLearningEngine`, `IOptimizationEngine`, `IPolicyRegistry`).
- **Server-Authoritative Safety Gates**: Under no circumstances can the orchestrator or an agent bypass Step 14 Human Approval or Step 15 Outbox verification. Direct `GENERATED -> EXECUTION` is architecturally impossible.
- **Deterministic Checkpoint Recovery**: Resumes execution from the exact failed/waiting stage without re-executing completed side-effects.
- **₹0 Infrastructure**: Pure TypeScript/Node.js + SQLite in WAL mode with zero paid cloud queues, SaaS schedulers, or external orchestrators.

### 1.3 Non-Goals
- **No Agent Runtime Conflation**: The Orchestrator is a business process workflow engine, NOT an LLM reasoning loop.
- **No Direct External Side Effects**: The Orchestrator never talks directly to external APIs or InstaFlow's database; all external actions go through Step 15 Durable Outbox.
- **No Live External Analytics Implementations**: Step 18 wires the lifecycle; live third-party connectors belong to subsequent integration steps.
- **No Unrestricted Autonomous Spending or Publishing**: Publishing, mass outreach, and high-impact policy changes strictly require human authorization.

---

## 2. Orchestration Architecture & Domain Boundaries

### 2.1 Separation of Concerns
```
+---------------------------------------------------------------------------------+
|                               INFLOURA ORCHESTRATOR                             |
|                                                                                 |
|  +---------------------+   +-----------------------+   +---------------------+  |
|  | Cycle State Machine |   | Stage Pipeline Router |   | Checkpoint Recovery |  |
|  +---------------------+   +-----------------------+   +---------------------+  |
|  | Concurrency Guard   |   | Event / Audit Ledger  |   | Idempotency Manager |  |
|  +---------------------+   +-----------------------+   +---------------------+  |
+---------------------------------------------------------------------------------+
                                      |
         +----------------------------+----------------------------+
         | Delegated Engine Invocations (Interfaces)              |
         v                                                         v
+-----------------------+  +------------------------+  +------------------------+
| Step 9-10 Research    |  | Step 11-12 Opportunity |  | Step 13 Content Gen    |
| & Trend Intelligence  |  | & Content Strategy     |  | & Validation Engine    |
+-----------------------+  +------------------------+  +------------------------+
         |                                                         |
         v                                                         v
+-----------------------+  +------------------------+  +------------------------+
| Step 14 HITL Approval |  | Step 15 Outbox Gateway |  | Step 16-17 Analytics & |
| Server-Authoritative  |  | Durable Worker Lease   |  | Autonomous Optimization|
+-----------------------+  +------------------------+  +------------------------+
```

### 2.2 Orchestrator vs. Agent Runtime vs. Tools
| Subsystem | Primary Responsibility | State Mutability |
| :--- | :--- | :--- |
| **Orchestrator** | Coordinates multi-stage marketing cycle, manages checkpoints, handles retries/crashes | Mutates `marketing_cycles` & `cycle_stages` state |
| **Agent Runtime** | Executes cognitive reasoning, prompt templates, and tool calls | Stateless reasoning sessions bounded by context |
| **Tool System** | Governed capability executor with permission checks | Sandboxed execution of discrete capabilities |
| **Approval System** | Server-authoritative human authorization gate | Records immutable human decisions |
| **Execution Gateway**| Durable outbox dispatcher with atomic worker leases | Dispatches approved actions to external adapters |

---

## 3. Marketing Cycle & Stage Model

### 3.1 Marketing Cycle Data Model (`MarketingCycle`)
```typescript
export type CycleTriggerType =
  | 'SCHEDULED_CRON'
  | 'MANUAL_OPERATOR'
  | 'EVENT_TRIGGER'
  | 'OPTIMIZATION_FEEDBACK'
  | 'EXPERIMENT_RUN';

export type CycleState =
  | 'CREATED'
  | 'RUNNING'
  | 'WAITING_FOR_APPROVAL'
  | 'WAITING_FOR_DEPENDENCY'
  | 'PAUSED'
  | 'COMPLETED'
  | 'PARTIALLY_COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type CycleStageType =
  | 'RESEARCH'
  | 'TREND_ANALYSIS'
  | 'OPPORTUNITY_ANALYSIS'
  | 'CONTENT_STRATEGY'
  | 'CONTENT_GENERATION'
  | 'VALIDATION'
  | 'HUMAN_APPROVAL'
  | 'EXECUTION'
  | 'MEASUREMENT'
  | 'LEARNING'
  | 'OPTIMIZATION';

export interface MarketingCycle {
  id: string; // cyc_...
  triggerType: CycleTriggerType;
  correlationId: string;
  scope: PolicyScope; // target audience, channel, format, pillar
  state: CycleState;
  currentStage: CycleStageType;
  activePolicyVersionId: string | null;
  idempotencyKey: string;
  
  // Artifact & Lineage References
  researchSignalIds: string[];
  trendSignalIds: string[];
  opportunityIds: string[];
  strategyPlanId: string | null;
  generatedContentDraftIds: string[];
  approvalRequestIds: string[];
  outboxMessageIds: string[];
  observationIds: string[];
  evaluationIds: string[];
  learningIds: string[];
  proposalIds: string[];

  // Timing & Operational Stats
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  pausedAt: string | null;
  failureReason: string | null;
  retryCount: number;
  metadata: Record<string, unknown>;
}
```

### 3.2 Cycle Stage Model (`CycleStage`)
```typescript
export type StageStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'WAITING'
  | 'COMPLETED'
  | 'SKIPPED'
  | 'FAILED'
  | 'CANCELLED';

export interface CycleStage {
  id: string; // stg_...
  cycleId: string;
  stageType: CycleStageType;
  sequenceOrder: number;
  status: StageStatus;
  idempotencyKey: string;
  
  // Checkpoint Payload
  inputReferences: Record<string, unknown>;
  outputReferences: Record<string, unknown>;
  
  // Execution & Retry Diagnostics
  attemptCount: number;
  maxAttempts: number;
  startedAt: string | null;
  completedAt: string | null;
  lastHeartbeatAt: string | null;
  errorName: string | null;
  errorMessage: string | null;
  isRetryable: boolean;
}
```

---

## 4. State Machine & Transition Rules

### 4.1 Cycle Lifecycle State Machine
```mermaid
stateDiagram-v2
    [*] --> CREATED
    CREATED --> RUNNING : Start Cycle
    
    RUNNING --> WAITING_FOR_APPROVAL : Needs Human Review
    WAITING_FOR_APPROVAL --> RUNNING : Approved / Revised
    WAITING_FOR_APPROVAL --> CANCELLED : Rejected / Terminated
    
    RUNNING --> WAITING_FOR_DEPENDENCY : Downstream Unavailable
    WAITING_FOR_DEPENDENCY --> RUNNING : Dependency Restored
    
    RUNNING --> PAUSED : Operator Pause
    PAUSED --> RUNNING : Operator Resume
    
    RUNNING --> COMPLETED : All Stages Succeeded
    RUNNING --> PARTIALLY_COMPLETED : Non-Fatal Stage Degraded
    RUNNING --> FAILED : Fatal Stage Error Exceeded Retries
    
    CREATED --> CANCELLED : Operator Cancel
    RUNNING --> CANCELLED : Operator Cancel
    PAUSED --> CANCELLED : Operator Cancel
    
    COMPLETED --> [*]
    PARTIALLY_COMPLETED --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
```

### 4.2 Strict Transition Validation Table
| Current State | Valid Next States | Trigger / Condition |
| :--- | :--- | :--- |
| `CREATED` | `RUNNING`, `CANCELLED` | Orchestrator claims cycle or operator cancels |
| `RUNNING` | `WAITING_FOR_APPROVAL`, `WAITING_FOR_DEPENDENCY`, `PAUSED`, `COMPLETED`, `PARTIALLY_COMPLETED`, `FAILED`, `CANCELLED` | Stage checkpoint requirements, pause, or completion |
| `WAITING_FOR_APPROVAL` | `RUNNING`, `CANCELLED` | Human submits decision via Step 14 `recordDecision` |
| `WAITING_FOR_DEPENDENCY`| `RUNNING`, `PAUSED`, `FAILED`, `CANCELLED` | Health-check restores or max timeout reached |
| `PAUSED` | `RUNNING`, `CANCELLED` | Operator explicitly resumes or cancels |
| `COMPLETED` | *(Terminal)* | None |
| `PARTIALLY_COMPLETED` | *(Terminal)* | None |
| `FAILED` | `RUNNING` *(via Operator Retry Action only)* | Human operator triggers stage-specific retry |
| `CANCELLED` | *(Terminal)* | None |

*Fail-Closed Guard: Any transition not explicitly permitted in the table throws `InvalidCycleStateTransitionError` and rolls back transaction.*

---

## 5. Stage Execution Flow & Domain Delegations

### 5.1 Stage 1: RESEARCH
- **Executor**: `IWebResearchTool`
- **Inputs**: `cycle.scope` (keywords, channels, target audience).
- **Execution**: Fetches raw market signals.
- **Idempotency Key**: `sha256("RESEARCH" + cycle.id + cycle.scope)`.
- **Output Checkpoint**: `researchSignalIds: string[]`.

### 5.2 Stage 2: TREND_ANALYSIS
- **Executor**: `ITrendIntelligenceEngine`
- **Inputs**: `researchSignalIds`.
- **Execution**: Aggregates signals into scored `TrendSignal` records.
- **Output Checkpoint**: `trendSignalIds: string[]`.

### 5.3 Stage 3: OPPORTUNITY_ANALYSIS
- **Executor**: `IOpportunityEngine` + `IPolicyRegistry`
- **Inputs**: `trendSignalIds`, `cycle.scope`, dynamic weights resolved from `PolicyRegistry.resolveScoringWeights(cycle.scope)`.
- **Execution**: Generates ranked `MarketingOpportunity` items.
- **Output Checkpoint**: `opportunityIds: string[]`, `activePolicyVersionId: string`.

### 5.4 Stage 4: CONTENT_STRATEGY
- **Executor**: `IContentStrategyEngine` + `IPolicyRegistry`
- **Inputs**: `opportunityIds`, strategy rules from `PolicyRegistry.resolveStrategyRules(cycle.scope)`.
- **Execution**: Produces structured `ContentStrategyPlan` with themes, hook types, formats, CTAs.
- **Output Checkpoint**: `strategyPlanId: string`.

### 5.5 Stage 5: CONTENT_GENERATION
- **Executor**: `IContentGenerationEngine`
- **Inputs**: `strategyPlanId`, content briefs.
- **Execution**: Generates provider-abstracted copy/assets.
- **Output Checkpoint**: `generatedContentDraftIds: string[]` (all in status `NEEDS_REVIEW`).

### 5.6 Stage 6: VALIDATION
- **Executor**: Orchestrator Internal Safety & Schema Validator
- **Checks**:
  1. Content length, format, and structure match platform constraints.
  2. Brand safety keywords & compliance constraints verified.
  3. Canonical content snapshot hash computed and verified.
- **Output Checkpoint**: Validation result metadata.

### 5.7 Stage 7: HUMAN_APPROVAL (Server-Authoritative Pause)
- **Executor**: `IApprovalService` (Step 14)
- **Execution**:
  1. Submits drafts to Step 14 approval queue (`actionType: 'PUBLISH_CONTENT'`).
  2. Sets cycle state to `WAITING_FOR_APPROVAL`.
  3. Records `approvalRequestIds: string[]`.
- **Resumption**:
  - Polled or event-notified when `ApprovalRequest.status` changes to `APPROVED`, `REJECTED`, or `REVISION_REQUESTED`.
  - If `REVISION_REQUESTED`: Re-routes back to Stage 5 (`CONTENT_GENERATION`) with revision comments and increments version number.
  - If `REJECTED`: Stage marks draft cancelled. If all drafts rejected, cycle transitions cleanly to `CANCELLED`.
  - If `APPROVED`: Confirms cryptographic payload hash matches and proceeds to Stage 8.

### 5.8 Stage 8: EXECUTION (Outbox Enqueue)
- **Executor**: `IExecutionGateway` (Step 15)
- **Execution**:
  1. Verifies `ApprovalRequest.status === 'APPROVED'`.
  2. Submits approved content payload to Durable Outbox with atomic idempotency key:
     `sha256("EXEC" + draftId + contentVersion + approvalId)`.
  3. Background `ExecutionWorker` dispatches to destination adapter with atomic worker lease.
- **Output Checkpoint**: `outboxMessageIds: string[]`.

### 5.9 Stage 9: MEASUREMENT (Delayed Scheduling)
- **Executor**: `IAnalyticsLearningEngine` (Step 16)
- **Timing Model**:
  - Actions require real-world engagement time before meaningful metrics exist.
  - Initial check verifies execution delivery acknowledgement (`primaryMetricValue` baseline).
  - Configures observation collection window (e.g. `T+24h` / `T+7d`).
- **Output Checkpoint**: `observationIds: string[]`.

### 5.10 Stage 10: LEARNING
- **Executor**: `IAnalyticsLearningEngine` (Step 16)
- **Execution**:
  1. Computes derived metrics from observations.
  2. Runs deterministic `evaluatePerformance(actionId, metrics, baseline)`.
  3. Extracts `MarketingLearningRecord` items with strict sample size and attribution confidence gates.
- **Output Checkpoint**: `evaluationIds: string[]`, `learningIds: string[]`.

### 5.11 Stage 11: OPTIMIZATION
- **Executor**: `IOptimizationEngine` (Step 17)
- **Execution**:
  1. Evaluates validated learnings from Stage 10.
  2. Generates scoped `OptimizationProposal` items (`status: PENDING_APPROVAL` or `EXPERIMENT_REQUIRED`).
  3. High-impact policy proposals automatically submit to Step 14 approval queue (`UPDATE_MARKETING_POLICY`).
- **Output Checkpoint**: `proposalIds: string[]`.

---

## 6. Crash Recovery & Resumption Engine

### 6.1 Checkpoint Invariant
Every stage transition is committed to SQLite inside an **atomic transaction** updating:
1. `cycle_stages` row for current stage -> `COMPLETED` with `outputReferences`.
2. `marketing_cycles` row -> `currentStage = nextStage`, updated artifact ID lists, `lastHeartbeatAt = CURRENT_TIMESTAMP`.

### 6.2 Recovery Protocol on Startup
When the Orchestrator daemon initializes:
```mermaid
flowchart TD
    Start[Orchestrator Boots] --> QueryActive[Query cycles with state RUNNING or WAITING_FOR_APPROVAL]
    QueryActive --> CheckHeartbeat{Is Stage RUNNING and Heartbeat Expired > 5m?}
    
    CheckHeartbeat -- Yes --> InspectStage[Inspect Incomplete Stage Checkpoint]
    CheckHeartbeat -- No --> CheckWaitingApproval{State is WAITING_FOR_APPROVAL?}
    
    InspectStage --> CheckIdempotency{Has Idempotent Output in Stage / DB?}
    CheckIdempotency -- Yes --> MarkStageComplete[Mark Stage COMPLETED and Advance]
    CheckIdempotency -- No --> ReattemptStage[Re-execute Stage with Attempt + 1]
    
    CheckWaitingApproval -- Yes --> CheckApprovalState[Query Step 14 Approval Status]
    CheckApprovalState --> ResumeIfApproved[Resume if APPROVED / Stay WAITING if PENDING]
```

---

## 7. Concurrency & Resource Locking

### 7.1 Scope Partitioning
To prevent wasteful duplicate content generation or conflicting campaigns, marketing cycles are partitioned by `PolicyScope`:
- **Audience + Channel Dimension Key**: `sha256(scope.targetAudience + ":" + scope.channel)`.
- Multiple cycles targeting **different** channels/audiences execute **concurrently**.
- Cycles targeting the **identical** audience + channel must acquire a non-blocking lease in `marketing_cycle_locks`. If locked, new cycle waits or rejects based on trigger priority.

### 7.2 Policy Activation Serialization
- Optimization policy activation in Step 17 acquires an exclusive, atomic write transaction on `optimization_policy_versions`.
- Active marketing cycles bind to an immutable `policyVersionId` snapshot at Stage 3 (`OPPORTUNITY_ANALYSIS`). A mid-cycle policy update will never cause non-deterministic behavior inside an in-flight cycle.

---

## 8. Failure Modes & Resilience Analysis

| Failure Mode | Detection Mechanism | Recovery & Fail-Closed Behavior |
| :--- | :--- | :--- |
| **Node / Process Crash during Content Generation** | Stale heartbeat on stage `CONTENT_GENERATION` | On restart, checks if draft exists in `drafts` table. If yes, marks stage completed; if no, re-executes generation. |
| **Crash during Outbox Execution Dispatch** | Step 15 `ExecutionWorker` lease expiration | Step 15 worker lease expires automatically; re-claimed by next worker tick. Outbox idempotency prevents duplicate dispatch. |
| **InstaFlow API Down / Gateway Timeout** | Step 15 adapter catches network error / 503 | Step 15 outbox marks retry with exponential backoff. Cycle moves to `WAITING_FOR_DEPENDENCY`. |
| **SQLite DB Locked / Busy** | `SqliteError: database is locked` | SQLite WAL mode + busy timeout (5000ms) with exponential retry backoff. |
| **Rogue Agent Tries Direct Execution Bypass** | Step 15 Gateway requires verified `ApprovalRequest.status === 'APPROVED'` | Server throws `UnauthorizedExecutionError`; execution immediately rejected. |
| **Prompt Injection in Market Signal** | Schema validator and strict JSON-typed policy records | Signals remain inert text strings; no shell/eval execution possible. |
| **Measurement Data Unavailable at Cycle Completion** | Stage 9 query returns 0 metrics | Stage 9 registers delayed checkpoint and cycle completes marketing delivery, scheduling detached measurement tick. |

---

## 9. Observability & Audit Trail

### 9.1 Cycle Event Log Schema (`cycle_events`)
All lifecycle events are recorded in an append-only audit ledger:
- `id`: `evt_...`
- `cycleId`: References `marketing_cycles.id`
- `stageType`: Current stage
- `eventType`: `CYCLE_STARTED`, `STAGE_STARTED`, `STAGE_COMPLETED`, `STAGE_FAILED`, `WAITING_FOR_APPROVAL`, `APPROVAL_RECORDED`, `OUTBOX_ENQUEUED`, `EXECUTION_ACKNOWLEDGED`, `CYCLE_COMPLETED`, etc.
- `correlationId`: Distributed trace ID
- `actorType`: `SYSTEM` | `AGENT` | `HUMAN_OPERATOR`
- `actorId`: Identity string
- `payload`: Structured JSON details
- `timestamp`: ISO-8601 string

---

## 10. Verification & Test Plan Strategy

The Step 18 Orchestrator will be verified with **30+ deterministic automated tests**:
1. **Full Happy-Path Lifecycle**: `CREATED -> RESEARCH -> TRENDS -> OPPORTUNITIES -> STRATEGY -> CONTENT -> APPROVAL -> EXECUTION -> MEASUREMENT -> LEARNING -> OPTIMIZATION -> COMPLETED`.
2. **Cycle Model Integrity**: Unique IDs, correlation IDs, timestamps, and schema validation.
3. **Stage Checkpoint Serialization**: Input and output references persisted accurately across stages.
4. **Invalid State Transition Fail-Closed**: Throws `InvalidCycleStateTransitionError` on illegal jumps.
5. **Duplicate Cycle Idempotency**: Identical trigger idempotency key returns existing active cycle.
6. **Stage-Level Idempotency**: Repeated execution of completed stage returns cached checkpoint.
7. **Crash Recovery — Mid-Generation**: Restores stage from database draft checkpoint without re-running LLM.
8. **Crash Recovery — Approval Waiting**: Resumes correctly on restart when approval request is approved.
9. **Approval Rejection Flow**: Cycle marks rejected content cancelled and terminates cleanly.
10. **Approval Revision Flow**: Re-routes back to content generation with revision feedback.
11. **Agent Self-Approval Rejection**: Enforces `UnauthorizedPolicyActivationError` / `UnauthorizedExecutionError`.
12. **Outbox Idempotency Binding**: Execution Gateway receives cryptographically verified approval hash.
13. **Dependency Outage (`WAITING_FOR_DEPENDENCY`)**: Enters waiting state on external outage and recovers.
14. **Partial Completion Degradation**: Non-fatal channel failures produce `PARTIALLY_COMPLETED` status.
15. **Fatal Error Boundary**: Fatal unrecoverable errors transition cycle to `FAILED` with diagnostic logs.
16. **Operator Manual Pause / Resume**: Cycle halts execution when paused and resumes cleanly.
17. **Operator Cancellation**: Cancelled cycle immediately halts downstream stages.
18. **Scoped Concurrency Locking**: Parallel cycles for different audiences succeed; identical scope blocks.
19. **Policy Version Snapshot Immutability**: Mid-cycle policy update does not mutate in-flight cycle policy.
20. **Delayed Measurement Window Scheduling**: Non-blocking observation checkpointing.
21. **Optimization Proposal Integration**: Connects Step 16 learnings to Step 17 proposals seamlessly.
22. **Privilege Escalation Prevention**: Orchestrator cannot invoke forbidden tools or bypass approvals.
23. **Structured Audit Event Trail**: All transitions record tamper-evident `cycle_events`.
24. **Deterministic Scope Precedence**: Verified against multi-audience test matrix.
25. **Zero Cloud Infrastructure Verification**: Runs 100% in-process with local SQLite WAL.

---

## 11. Proposed File Structure (For Implementation Phase)

```
packages/schemas/src/
  └── orchestrator.ts              # Cycle & Stage domain schemas and types
packages/database/src/schema/
  └── orchestrator.ts              # SQLite tables: marketing_cycles, cycle_stages, cycle_events, cycle_locks
packages/tools/src/orchestrator/
  ├── types.ts                     # Orchestration contracts & interfaces
  ├── errors.ts                    # Domain error classes
  ├── repository.interface.ts      # ICycleRepository contract
  ├── mock-cycle-repository.ts     # In-memory test repository
  ├── state-machine.ts             # CycleStateMachine transition validator
  ├── checkpoint-manager.ts        # Checkpoint serialization & crash recovery
  ├── stage-runner.ts              # Stage execution router & delegator
  ├── marketing-orchestrator.ts    # Main IMarketingOrchestrator implementation
  ├── index.ts                     # Module barrel exports
  └── test-orchestrator.ts         # 30-case deterministic test suite
```

---

## 12. Architectural Review Checklist & Invariant Confirmation

- [x] **No Direct External Side Effects**: Only Step 15 gateway dispatches external actions.
- [x] **No Direct Database Access to InstaFlow**: Controlled via API adapter contract.
- [x] **Strict HITL Gate**: Publishing and high-impact policy changes require human operator approval.
- [x] **Zero Paid Cloud Infrastructure**: Backed entirely by local SQLite with WAL mode.
- [x] **Decoupled Architecture**: Orchestrator relies strictly on domain interfaces (`IApprovalService`, `IExecutionGateway`, etc.).
- [x] **No Code/Schema Modifications Made During Planning**: Pure architecture specification.
