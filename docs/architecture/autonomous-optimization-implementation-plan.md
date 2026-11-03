# INFLOURA — Autonomous Optimization Loop Architecture & Implementation (Step 17)

## 1. Executive Summary

Step 17 completes the autonomous self-improving feedback loop of INFLOURA:

```
Step 16 Validated Learnings
        ↓
Optimization Intelligence (Proposal Generator)
        ↓
Deterministic Scoped Decision Policies (Policy Registry)
        ↓
Refined Opportunity Scoring & Content Strategy (Steps 11 & 12)
        ↓
Step 13 Content Generation
        ↓
Step 14 Human-in-the-Loop Approval (Mandatory Gate)
        ↓
Step 15 Execution Gateway & Durable Outbox
        ↓
Step 16 Analytics & Learning
        ↺
```

Step 17 is strictly bounded:
- **No Unrestricted Self-Modifying Code**: AI only modifies declarative marketing decision policies (weights, format multipliers, hook rules), never executable code, prompts, database schemas, or system outbox gateways.
- **Strict HITL Gate for High-Impact Policies**: Autonomous policy changes require Step 14 human operator review (`UPDATE_MARKETING_POLICY`). Rogue agent self-approvals are cryptographically and authoritatively rejected.
- **Evidence-Based & Statistically Guarded**: Only validated learnings with verified supporting evaluations (`sampleSize >= 10` and `confidenceLevel === 'HIGH'`) can be proposed. Small samples or weak attribution automatically route to `EXPERIMENT_REQUIRED`.
- **Zero Cloud Cost & Pure Determinism**: Backed entirely by local SQLite with WAL mode and immutable policy version lineage.

---

## 2. Core Architecture & Components

### 2.1 Domain Schemas (`@infloura/schemas`)
- `OptimizationTargetType`: `'OPPORTUNITY_SCORING' | 'CONTENT_STRATEGY' | 'HOOK_SELECTION' | 'FORMAT_SELECTION' | 'CHANNEL_SELECTION' | 'CTA_SELECTION'`
- `PolicyScope`: Scoped to `targetAudience`, `funnelStage`, `contentPillar`, `channel`, `contentFormat`, and `validUntil`.
- `OpportunityScoringWeights`: Rebalanced weights (`relevance`, `audienceFit`, `confidence`, `urgency`, `feasibility`) bounded between `0.0` and `0.60`, summing to `1.00 ± 0.001`.
- `ContentStrategyRules`: Preferred hook types, formats, CTAs, and priority multipliers.
- `OptimizationProposal`: Immutable record containing `currentConfiguration`, `proposedConfiguration`, `supportingLearningIds`, `supportingEvaluationIds`, `confidence`, `riskLevel`, `status`, and `rollbackConfiguration`.
- `OptimizationPolicyVersion`: Immutable version history containing `versionNumber`, `parentVersionId`, `configurationHash`, `scopeSpecificityScore`, `status`, `activatedBy`, and `activatedAt`.
- `OptimizationAuditEntry`: Tamper-evident ledger of all proposal generation, approval submission, activation, expiration, and rollback operations.

### 2.2 Database Layer (`packages/database`)
- Tables: `optimization_proposals`, `optimization_policy_versions`, `optimization_audit_logs`.
- Atomic SQLite operations with deterministic lineage tracking.

### 2.3 Deterministic Policy Registry & Scoped Precedence
- Computes scope specificity score: `channel` (10), `targetAudience` (10), `contentFormat` (8), `funnelStage` (8), `contentPillar` (5).
- Resolves most specific active policy.
- Fails closed on equal-specificity conflicts (`ConflictingPolicyError`).
- Falls back to default system baseline if no scoped policy matches.

### 2.4 Human Approval Security & Cryptographic Hash Binding
- Integrated directly with Step 14 `ApprovalService` and `IApprovalRepository`.
- Action type: `'UPDATE_MARKETING_POLICY'`.
- Canonical SHA-256 hash binding ensures proposals cannot be tampered with between human review and policy activation (`OptimizationApprovalHashMismatchError`).
- Rejects any approval where `approvedBy` begins with `'agent:'` (`UnauthorizedPolicyActivationError`).

---

## 3. Verification & Test Suite

All 30 deterministic test cases in `packages/tools/src/optimization/test-optimization-loop.ts` pass:
1. Valid Learning Generates Proposal
2. Learning Without Evidence Rejected
3. Configured Insufficient Sample Creates Experiment Proposal
4. Scope Preserved (No Blind Generalization)
5. Vanity Metric Drop Triggers Downgrade / Rejection
6. Objective Tradeoff Detection
7. Policy Versioning Lineage
8. Evidence Traceability
9. High-Impact Change Requires HITL Approval
10. Agent Self-Approval Rejection
11. Rollback Works Atomically
12. Expired Learning Ignored
13. Small Sample Cannot Become HIGH Confidence
14. Attribution Quality Affects Confidence
15. Incomparable Baseline Rejected
16. Scoped Opportunity Weight Resolver
17. Scoped Content Strategy Resolver
18. Experiment Control / Variant Generation
19. Failed Experiment Leaves Active Policy Unchanged
20. Winning Experiment Creates Proposal Rather Than Auto-Activation
21. Reproducible Decision Using Policy Version
22. Non-Self-Modifying Safety Guard
23. No Permission / Schema / Outbox Mutation
24. Prompt Injection in Evidence Remains Inert Data
25. Full Evidence Traceability Across Complete Chain
26. Equal-Specificity Policy Conflict Fails Closed
27. Weight Min/Max Bounds Check
28. Atomic Activation
29. Atomic Rollback
30. Approval Hash Mismatch Rejection
