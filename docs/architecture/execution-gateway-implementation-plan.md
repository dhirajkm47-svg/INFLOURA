# INFLOURA — Step 15: Execution & Action Gateway / Durable Outbox Architecture Plan

**Document Version:** 1.0.0  
**Status:** Approved Architectural Specification  
**Scope:** Step 15 Implementation Blueprint (Planning Only)

---

## 1. Executive Summary & Core Philosophy

INFLOURA enforces the strict governance invariant of **Supervised Autonomy**:
1. All generative and strategic processes operate autonomously up to candidate formulation (`status = 'NEEDS_REVIEW'`).
2. The Human Approval & HITL Gatekeeper (Step 14) authoritatively issues cryptographically bound approval decisions.
3. **The Execution & Action Gateway (Step 15)** is the sole downstream egress channel responsible for turning approved marketing directives into external side-effects (e.g. social posts, campaign updates, outbound webhooks).
4. **No action may ever execute without an authoritative, tamper-verified Human Approval reference.**
5. All external dispatches are decoupled through a **Durable SQLite Outbox** (`instaflow_outbox_events`) to guarantee at-least-once reliable delivery, deterministic idempotency, crash-resilience, and bounded retry recovery.

```mermaid
flowchart TD
    subgraph Step14["Step 14: Human Approval Layer"]
        DECISION["Human Operator Decision (APPROVED)"]
        AR["ApprovalRequest (status = APPROVED, payloadHash)"]
        DECISION --> AR
    end

    subgraph Step15["Step 15: Execution Gateway & Durable Outbox"]
        GW["Execution Gateway (validateApprovalBinding)"]
        OBX["Durable Outbox Queue (instaflow_outbox_events)"]
        WORKER["Execution Worker (Atomic Claim & Lease)"]
        REGISTRY["Adapter Registry"]
        
        AR -->|Enqueue Approved Action| GW
        GW -->|Persist Job with Idempotency Key| OBX
        OBX -->|Poll & Atomic Claim| WORKER
        WORKER -->|Resolve Destination Adapter| REGISTRY
        
        subgraph Adapters["Provider-Neutral Adapter Layer"]
            MOCK["MockExecutionAdapter (V1 ₹0 Deterministic)"]
            IG["InstagramAdapter (Future V2)"]
            LI["LinkedInAdapter (Future V2)"]
            WEB["WebsiteAdapter (Future V2)"]
        end
        
        REGISTRY --> MOCK
        REGISTRY -.-> IG
        REGISTRY -.-> LI
        REGISTRY -.-> WEB
        
        WORKER -->|Dispatch Payload| MOCK
        MOCK -->|Raw Untrusted Response| WORKER
        WORKER -->|Normalize Result & Check Retryability| RES["Normalized ExecutionResult"]
        
        RES -->|Success| SENT["Mark SENT"]
        RES -->|Transient Failure & Retries Left| RETRY["Reschedule PENDING (Backoff)"]
        RES -->|Permanent Error / Retries Exhausted| DEAD["Mark DEAD_LETTER"]
    end

    SENT & DEAD --> MEASURE["Future Step 16: Measurement & Learning Boundary"]
```

---

## 2. Current-Code Integration Analysis

| Component / Layer | Existing State | Step 15 Integration Action | Rationale |
| :--- | :--- | :--- | :--- |
| **`packages/database/src/schema/outbox.ts`** | `instaflow_outbox_events` with `id`, `eventType`, `payload`, `status`, `retryCount`, `maxRetries`, `lastAttemptAt`, `nextAttemptAt`, `errorLog`, `createdAt`, `updatedAt`. | **Reuse 100% Unchanged (Zero Migrations)**. | Existing schema is fully capable of storing structured execution jobs in JSON `payload` and managing atomic state transitions. |
| **`packages/database/src/repositories/outbox.repository.ts`** | `SqliteOutboxRepository` with atomic `claimEligibleEvents`, `markSent`, `markFailed`, `markDeadLetter`, `rescheduleRetry`. | **Reuse & Extend Interface**. | Leverage existing synchronous SQLite transaction claiming and lease timeout window. |
| **`packages/schemas/src/outbox.ts`** | `OutboxStatusSchema`, `OutboxEventTypeSchema`. | **Extend `OutboxEventTypeSchema`** to include `'EXECUTE_MARKETING_ACTION'`. | Allows typed dispatch without breaking existing event taxonomy. |
| **`packages/tools/src/approval/`** | `ApprovalService`, `computeCanonicalApprovalHash`, `ApprovalRequest`. | **Incorporate Approval Verifier**. | Gateway validates approval existence, status (`APPROVED`), and recalculates canonical SHA-256 hash before queuing. |
| **`packages/tools/src/executor/`** | `IToolExecutor`, `ToolRiskLevel` (`EXTERNAL_ACTION`). | **Maintain Safety Boundary**. | High-risk external tools route through approval-backed gateway. |

---

## 3. Domain Model: Executable Action vs Approved Content

To prevent domain coupling and accidental mutation, Step 15 strictly separates **Approved Content** (the creative artifact) from an **Executable Action** (the transactional dispatch instruction).

```mermaid
classDiagram
    class GeneratedContent {
        +string id
        +number version
        +ContentType contentType
        +string primaryBody
        +StructuredContent structuredContent
        +ContentQualityReport qualityReport
    }

    class ApprovalRequest {
        +string id
        +string draftId
        +ApprovalStatus status
        +string payloadHash
        +string approvedBy
        +string approvedAt
    }

    class ExecutableAction {
        +string actionId
        +string approvalId
        +string contentId
        +number contentVersion
        +ActionType actionType
        +DestinationChannel channel
        +string expectedPayloadHash
        +string idempotencyKey
        +string correlationId
        +Record payload
        +string createdAt
    }

    class NormalizedExecutionResult {
        +string actionId
        +string idempotencyKey
        +ExecutionStatus status
        +string externalReferenceId
        +boolean isRetryable
        +string errorCategory
        +Record safeMetadata
        +number durationMs
        +string executedAt
    }

    GeneratedContent --> ApprovalRequest : reviewed via
    ApprovalRequest --> ExecutableAction : authorizes
    ExecutableAction --> NormalizedExecutionResult : produces
```

### 3.1 Field Immutability & Safety
- **Immutable Fields**: `actionId`, `approvalId`, `contentId`, `contentVersion`, `actionType`, `channel`, `expectedPayloadHash`, `idempotencyKey`, `correlationId`, `payload`. (Never mutated during execution or retry).
- **Mutable Execution State**: Stored in `instaflow_outbox_events` columns (`status`, `retryCount`, `lastAttemptAt`, `nextAttemptAt`, `errorLog`).

---

## 4. Formal State Machines & Lifecycle

### 4.1 End-to-End Execution Lifecycle
```mermaid
stateDiagram-v2
    [*] --> READY_FOR_EXECUTION: Approval Step 14 (APPROVED)
    
    READY_FOR_EXECUTION --> QUEUED: Gateway Enqueues Outbox Event (status = PENDING)
    
    QUEUED --> CLAIMED: Worker atomically claims job (lease window set)
    
    CLAIMED --> EXECUTING: Adapter dispatched
    
    EXECUTING --> COMPLETED: Adapter returns Success (status = SENT)
    EXECUTING --> RETRY_SCHEDULED: Adapter returns Transient Error (status = PENDING, exponential backoff)
    EXECUTING --> DEAD_LETTER: Permanent Error or Max Retries Exhausted (status = DEAD_LETTER)
    
    RETRY_SCHEDULED --> CLAIMED: Backoff elapsed & claimed
    
    CLAIMED --> QUEUED: Lease timeout expired (unclaimed crash recovery)
    
    COMPLETED --> [*]
    DEAD_LETTER --> [*]
```

### 4.2 Prohibited State Transitions
The Gateway and Outbox enforce the following domain boundaries:
1. ❌ **`GENERATED` $\rightarrow$ `EXECUTING`**: Bypasses human review.
2. ❌ **`NEEDS_REVIEW` $\rightarrow$ `EXECUTING`**: Content has not received an approval decision.
3. ❌ **`PENDING_APPROVAL` $\rightarrow$ `EXECUTING`**: Human decision is still in progress.
4. ❌ **`REJECTED` $\rightarrow$ `EXECUTING`**: Explicitly dismissed proposals cannot be dispatched.
5. ❌ **`REVISION_REQUESTED` $\rightarrow$ `EXECUTING`**: Stale drafts cannot be executed.
6. ❌ **`AGENT` $\rightarrow$ `APPROVED` $\rightarrow$ `EXECUTING`**: Autonomous agents cannot grant approval tokens.

---

## 5. Deterministic Idempotency Strategy

To prevent duplicate social posts, double-clicks, and redundant external API mutations:

### 5.1 Idempotency Key Formula
$$\text{idempotencyKey} = \text{SHA-256}\left(\text{approvalId} + \text{"::"} + \text{contentVersion} + \text{"::"} + \text{actionType} + \text{"::"} + \text{channel}\right)$$

### 5.2 Multi-Layer Idempotency Enforcement
1. **Gateway Enqueue Layer**:
   - When `enqueueAction()` is invoked, the gateway checks `instaflow_outbox_events` for any existing job with matching `payload.idempotencyKey`.
   - If a job already exists with `status IN ('PENDING', 'SENT')`:
     - Returns the existing job ID immediately without creating a duplicate (`IDEMPOTENT_DUPLICATE_ACCEPTED`).
   - If a job previously reached `DEAD_LETTER`:
     - Rejection or re-enqueue requires explicit human operator intervention.
2. **Worker Claim Layer**:
   - SQLite synchronous transaction ensures only a single worker instance claims an eligible event.
   - The event's `next_attempt_at` is advanced by $+5\text{ minutes}$ during claim to create an atomic execution lease.
3. **Adapter Dispatch Layer**:
   - `idempotencyKey` is passed into `IExecutionAdapter.execute(context)`. Downstream adapters forward this key as an `Idempotency-Key` or `client_mutation_id` header to third-party endpoints.

---

## 6. Provider-Neutral Adapter Architecture

```typescript
export interface ExecutionContext {
  actionId: string;
  idempotencyKey: string;
  correlationId: string;
  channel: string;
  actionType: string;
  content: {
    title: string;
    hookText: string;
    primaryBody: string;
    caption: string;
    callToActionText: string;
    keywordTrigger?: string | undefined;
    hashtags: string[];
    structuredContent?: unknown;
  };
  attemptNumber: number;
}

export interface IExecutionAdapter {
  readonly channelName: string;
  execute(context: ExecutionContext): Promise<AdapterExecutionOutput>;
}
```

### 6.1 `MockExecutionAdapter` (₹0 V1 Local Deterministic Engine)
- Zero external network dependencies.
- Simulates realistic provider behaviors based on payload triggers or test configurations:
  - **Success Mode**: Returns deterministic mock post ID (e.g. `mock_ig_post_982a1`) with simulated timestamp and zero latency.
  - **Transient Failure Mode**: Simulates network timeout / HTTP 429 rate limit (flags `isRetryable = true`).
  - **Permanent Failure Mode**: Simulates policy violation / account authorization invalidation (flags `isRetryable = false`).

---

## 7. Normalized Result Model & Untrusted Data Isolation

External provider responses (e.g. Instagram Graph API errors, webhook payloads, social IDs) are **untrusted data**:
1. **No Instruction Execution**: Response bodies are never evaluated as code or prompts.
2. **Sanitization & Redaction**: Raw headers containing access tokens, bearer tokens, or API keys are stripped before writing to `errorLog` or `safeMetadata`.
3. **Normalized Error Taxonomy**:

| Error Category | Retryable? | Expected Action | Example Provider Codes |
| :--- | :---: | :--- | :--- |
| **`NETWORK_TIMEOUT`** | ✅ Yes | Exponential backoff retry | `ETIMEDOUT`, `ECONNRESET`, `504 Gateway Timeout` |
| **`RATE_LIMITED`** | ✅ Yes | Backoff retry with jitter | `429 Too Many Requests`, `OAuthRateLimitException` |
| **`SERVICE_UNAVAILABLE`**| ✅ Yes | Backoff retry | `503 Service Unavailable`, `502 Bad Gateway` |
| **`AUTHENTICATION_FAILED`**| ❌ No | Immediate Dead-Letter & Alert | `401 Unauthorized`, `InvalidOAuthTokenException` |
| **`INVALID_PAYLOAD`** | ❌ No | Immediate Dead-Letter | `400 Bad Request`, `MalformedMediaUrlException` |
| **`POLICY_VIOLATION`** | ❌ No | Immediate Dead-Letter | `403 Forbidden`, `InstagramSpamPolicyFilter` |
| **`UNKNOWN_ERROR`** | ❌ No | Fail-closed | Unhandled runtime exception |

---

## 8. Bounded Retry & Worker Lease Strategy

### 8.1 Exponential Backoff Formula
$$\text{delaySeconds} = \min\left(3600, 5 \times 2^{\text{retryCount}} + \text{jitter}(0, 5)\right)$$

- **Attempt 1**: $+10\text{ seconds}$
- **Attempt 2**: $+20\text{ seconds}$
- **Attempt 3**: $+40\text{ seconds}$
- **Attempt 4**: $+80\text{ seconds}$
- **Attempt 5**: $+160\text{ seconds}$
- **Exhaustion (attempt $\ge \text{maxRetries}$)**: Transitions to `DEAD_LETTER`.

### 8.2 Worker Execution Cycle
```mermaid
flowchart TD
    POLL["Worker Tick (pollIntervalMs = 1000)"] --> CLAIM["SqliteOutboxRepository.claimEligibleEvents(batchSize = 5)"]
    CLAIM --> CHECK{"Any Claimed Events?"}
    CHECK -->|No| SLEEP["Sleep until next tick"]
    CHECK -->|Yes| PROCESS["For each event:"]
    
    PROCESS --> ADAPTER["Resolve Adapter for event.payload.channel"]
    ADAPTER --> DISPATCH["adapter.execute(context)"]
    
    DISPATCH --> RESULT{"Result Status"}
    RESULT -->|SUCCESS| M_SENT["markSent(event.id)"]
    RESULT -->|TRANSIENT_ERROR & retry < maxRetries| M_RETRY["rescheduleRetry(event.id, nextAttemptAt)"]
    RESULT -->|PERMANENT_ERROR or retry >= maxRetries| M_DEAD["markDeadLetter(event.id, errorLog)"]
```

---

## 9. Security & Anti-Bypass Governance

1. **Authorization Gate**:
   - Enqueueing execution requests requires `executions:write` scope.
   - Reading execution status and outbox queues requires `executions:read` scope.
2. **Approval Binding Verification**:
   - Before writing to `instaflow_outbox_events`, the Gateway verifies:
     a) `approval.status === 'APPROVED'`
     b) `approval.approvedBy !== null && !approval.approvedBy.startsWith('agent:')`
     c) `computeCanonicalApprovalHash(payload) === approval.payloadHash`
3. **No Secret Leakage**:
   - Outbox payloads store logical references (`contentId`, `strategyId`, `channel`, `payload`).
   - Platform credentials and API keys are injected exclusively at runtime via secure environment configurations and are never serialized into SQLite.

---

## 10. Measurement & Analytics Boundary

Upon completing an execution (`markSent`), the worker constructs a structured `ExecutionMeasurementEvent`:
- `actionId`, `idempotencyKey`, `channel`, `format`, `strategyId`, `opportunityId`, `trendId`
- `publishedAt`, `durationMs`, `retryCount`, `externalReferenceId`

This event is emitted to an internal event sink (or logged to safe telemetry) to serve as the ingestion source for **Step 16 (Measurement / Learning Engine)** without introducing analytics dependencies in Step 15.

---

## 11. Testing & Verification Matrix (20 Planned Scenarios)

1. **Approved Action Enqueue**: Valid `APPROVED` content creates `PENDING` outbox job with deterministic idempotency key.
2. **Unapproved Action Rejection**: Draft in `NEEDS_REVIEW` or `PENDING` rejected with `UnapprovedActionError`.
3. **Rejected Content Rejection**: Draft in `REJECTED` or `REVISION_REQUESTED` rejected.
4. **Approval Hash Tamper Detection**: Modified content payload differing from `approval.payloadHash` rejected.
5. **Agent Self-Approval Rejection**: Approval record created by an agent rejected at the gateway.
6. **Deterministic Idempotency Key**: Identical approval parameters yield identical SHA-256 idempotency key.
7. **Duplicate Enqueue Guard**: Re-submitting identical action returns existing job ID without duplicate row.
8. **Atomic Worker Claim**: `claimEligibleEvents` claims pending job and sets 5-minute lease window.
9. **Concurrent Worker Race**: Two worker instances claiming simultaneously; exactly one receives the job.
10. **Successful Mock Execution**: `MockExecutionAdapter` dispatches payload; event transitions to `SENT`.
11. **Transient Failure Retry**: Network timeout flags `isRetryable = true`, advances `retryCount`, reschedules `nextAttemptAt`.
12. **Permanent Failure Dead-Letter**: Authentication / Policy error immediately transitions to `DEAD_LETTER` without retry.
13. **Retry Exhaustion**: Job failing repeatedly transitions to `DEAD_LETTER` upon reaching `maxRetries = 5`.
14. **Lease Expiry Recovery**: Worker crashing during execution leaves job recoverable after lease expiration.
15. **Adapter Resolution**: Correct adapter resolved for specified channel (`INSTAGRAM` vs `LINKEDIN`).
16. **Untrusted Provider Isolation**: Malicious or script-injected text in provider response treated strictly as passive text.
17. **Credential Redaction**: Error logs containing simulated Authorization tokens are redacted before DB write.
18. **Correlation ID Propagation**: `correlationId` preserved from initial request through outbox event to execution result.
19. **Fail-Closed Upstream Protection**: Outbox execution failure leaves upstream `ApprovalRequest` and `ContentStrategy` intact.
20. **Full Monorepo Regression**: All existing 187 tests continue to pass with zero failures.

---

## 12. Proposed Implementation File List

```
packages/tools/src/execution/
├── errors.ts                        # Domain error classes (UnapprovedActionError, IdempotencyConflictError, etc.)
├── types.ts                         # Execution domain interfaces and types
├── hasher.ts                        # Idempotency key generator
├── adapter.interface.ts             # IExecutionAdapter interface contract
├── mock-adapter.ts                  # Deterministic ₹0 MockExecutionAdapter
├── registry.ts                      # AdapterRegistry for channel resolution
├── gateway.ts                       # ExecutionGateway (Approval verification & outbox enqueuing)
├── worker.ts                        # ExecutionWorker (Polling, claiming, leasing, and dispatching)
├── index.ts                         # Barrel export
└── test-execution-gateway.ts        # Comprehensive 20-scenario test suite
```

---

## 13. Explicit Non-Goals (Scope Boundaries)

- ❌ **No Real Publishing**: No integration with real Instagram Graph API, Meta API, LinkedIn API, or YouTube Data API.
- ❌ **No Paid Cloud Infrastructure**: No AWS SQS, Redis, BullMQ, Kafka, or paid worker fleets.
- ❌ **No Database Migrations**: Uses existing `instaflow_outbox_events` schema with zero table modifications.
- ❌ **No Analytics / Metric Scraping**: Metric harvesting is deferred to Step 16.
- ❌ **No Autonomous Publishing**: Actions require Step 14 human approval tokens.
