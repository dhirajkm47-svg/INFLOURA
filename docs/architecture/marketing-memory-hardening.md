# INFLOURA Marketing Memory Hardening & Governance Architecture

## 1. Overview & Core Mission

The **Marketing Memory Governance System** ensures that INFLOURA's learning-to-memory-to-future-strategy loop operates with empirical rigor, deterministic confidence calibration, strict scope preservation, and historical provenance integrity.

A marketing learning record must **never** become an authoritative marketing truth or permanent policy merely because a single experiment succeeded or an LLM asserted high confidence.

---

## 2. 3-Tier Outcome Distinction

```mermaid
flowchart TD
    subgraph LevelA["Level A: Raw Measurement Observation"]
        A1["Action act_101 generated 14 qualified signups on Instagram Reel"]
        A2["Observation ID: obs_001 | Quality: VALID | Provenance: INSTAFLOW_TELEMETRY"]
    end

    subgraph LevelB["Level B: Derived Performance Evaluation"]
        B1["Baseline Comparison: Cohort median is 6 signups"]
        B2["Relative Lift: +133% | PerformanceGrade: STRONG_OUTPERFORMER"]
        B3["EvidenceStrength: STRONG | Sample Size: N=1 Post"]
    end

    subgraph LevelC["Level C: Governed Scoped Learning"]
        C1["Scope: Channel=INSTAGRAM, Audience=COURSE_CREATORS, Funnel=BOFU, Format=REEL"]
        C2["Insight: Problem-first hooks in Reels increase qualified DM signups for course creators"]
        C3["Status: ACTIVE | Confidence: MEDIUM (Provisional V1) | ValidUntil: 60 Days"]
        C4["Role: Strategy Guidance / Experiment Hypothesis (NOT Permanent Policy)"]
    end

    LevelA -->|Baseline & Attribution Engine| LevelB
    LevelB -->|Deterministic Evidence Gate & Scope Validation| LevelC
```

---

## 3. Governance Models & Rules

### A. Deterministic Confidence Model (Provisional V1 Policy)
Confidence is computed deterministically via `MemoryGovernanceEngine.calculateConfidence` and cannot be self-declared by LLM prompts:

| Confidence Level | Evidence Grade | Sample Size ($N$) | Evaluation Consistency | Attribution & Confounding Factors | Permitted Action |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **LOW** | `DIRECTIONAL_ONLY` | $N < 3$ or mixed | $< 70\%$ positive lift | Confounding variables present or single drop | **Experiment Hypothesis ONLY** |
| **MEDIUM** | `MODERATE` | $3 \le N < 10$ or single verified strong | $\ge 70\%$ positive lift | Authoritative telemetry, no vanity drop | **Strategy Guidance & Variant Prioritization** |
| **HIGH** | `STRONG` | $N \ge 10$ | $\ge 80\%$ consistency | $\ge 5$ distinct cycles, strong attribution | **Policy Proposal** (Requires Step 14 Approval) |

### B. Contradiction Lifecycle & History Preservation
When new evaluation evidence contradicts an active learning:

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: Evidence Gate Passed (N >= 1)
    ACTIVE --> CONFIRMED: Replicated across >= 3 cycles (Positive Lift)
    ACTIVE --> CONTESTED: New Evaluation shows Negative Lift
    CONTESTED --> SUPERSEDED: Newer stronger evidence (N_new >= 2 * N_old) resolves conflict
    CONTESTED --> EXPERIMENT_TRIGGERED: Scheduled A/B test to resolve uncertainty
    ACTIVE --> EXPIRED: Date.now() > ValidUntil
    CONFIRMED --> EXPIRED: Date.now() > ValidUntil
    EXPIRED --> ARCHIVED: Historical provenance preserved
```

**Invariant**: Historical learnings are **never deleted or silently overwritten**. Conflicting records remain linked via `contradictedByLearningId` or `supersededByLearningId`.

### C. Category-Appropriate Validity Windows & Recency Decay
- `CHANNEL_TIMING`: **30 days** (Platform algorithms and posting times decay rapidly).
- `FORMAT_RESONANCE`: **45 days** (Content format preferences decay medium).
- `HOOK_EFFECTIVENESS`: **60 days** (Messaging hooks valid ~60 days).
- `CTA_CONVERSION`: **60 days** (Conversion trigger keywords valid ~60 days).
- `AUDIENCE_PAIN_POINT`: **90 days** (Core audience pain points are durable).

Recency decay factor: Linear decay after $50\%$ of the validity window has elapsed. Expired learnings are automatically excluded from active strategy retrieval.

### D. Scoped Memory Retrieval
`MemoryRetrievalService` enforces strict multi-dimensional scope matching (`channel`, `targetAudience`, `funnelStage`, `contentFormat`, `contentPillar`):
- `EXACT` and `PARTIAL` matches with active/confirmed status provide strategy guidance.
- Cross-audience or cross-funnel matches are automatically routed to `CONVERT_TO_EXPERIMENT_HYPOTHESIS`.
- `CONTESTED` and weak directional learnings are never applied as authoritative rules.

---

## 4. Known Limitations & Future Work

1. **Provisional V1 Sample Size Heuristics**: The $N \ge 10$ threshold for `HIGH` confidence is an operational V1 heuristic; in large-scale multi-channel deployment, formal Bayesian statistical significance testing will supplement it.
2. **Channel Independence**: Currently audited for Instagram/social marketing operations; multi-platform cross-attribution will be expanded in future steps.
