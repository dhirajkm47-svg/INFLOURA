# INFLOURA — Step 11: Marketing Opportunity Engine Implementation Plan

**Document Version:** 1.0.0  
**Status:** Approved Plan  
**Target Package:** `packages/tools` (`packages/tools/src/opportunity-engine/`)  
**Execution Mode:** PLAN-ONLY (No code or dependencies implemented during this step)  

---

## 1. Executive Summary & Architectural Purpose

### 1.1 Why the Marketing Opportunity Engine Exists
INFLOURA’s mission is to grow **InstaFlow** by turning market insights into qualified awareness, website traffic, signups, Instagram connections, activated users, and paid conversions.

- **Step 9 (Web Research Tool)** answers: *"What public information exists on the web?"*
- **Step 10 (Trend Intelligence Engine)** answers: *"Is there verifiable evidence that a meaningful trend exists?"*
- **Step 11 (Marketing Opportunity Engine)** answers: *"Given this evidence-backed trend, does it create an actionable, high-leverage marketing opportunity for InstaFlow, and what strategic direction should we take?"*

```
┌────────────────────────────────────────────────────────┐
│                   Web Research Tool                    │
│             Gathers raw web citations & data           │
└───────────────────────────┬────────────────────────────┘
                            │ WebResearchResult[]
                            ▼
┌────────────────────────────────────────────────────────┐
│               Trend Intelligence Engine                │
│    Synthesizes corroborated, evidence-backed trends    │
└───────────────────────────┬────────────────────────────┘
                            │ TrendSignal[]
                            ▼
┌────────────────────────────────────────────────────────┐
│              Marketing Opportunity Engine              │
│  - Evaluates InstaFlow strategic alignment             │
│  - Matches target audience segments (Creators, Coaches)│
│  - Targets business outcomes (Signups, IG Connections) │
│  - Computes bounded, explainable Opportunity Scores    │
│  - Assesses Urgency, Impact, Effort, and Risk          │
│  - Recommends marketing direction (e.g. Position Trend)│
└───────────────────────────┬────────────────────────────┘
                            │ MarketingOpportunity[]
                            ▼
┌────────────────────────────────────────────────────────┐
│           Future Content Strategy & Copywriting        │
│          (Generates hooks, angles, drafts, posts)      │
└────────────────────────────────────────────────────────┘
```

---

## 2. Scope & Non-Goals

### 2.1 Responsibilities
- Ingest structured `TrendSignal[]` records from Step 10.
- Map trends against InstaFlow’s core business outcomes and target personas.
- Calculate deterministic, bounded Opportunity Scores ($S_{opportunity} \in [0, 1]$).
- Assess execution feasibility, audience fit, urgency, expected impact, and risk.
- Prescribe recommended strategic directions (e.g., `CREATE_EDUCATIONAL_CONTENT`, `POSITION_INSTAFLOW_AROUND_TREND`).
- Preserve end-to-end evidence traceability back to original research citations.
- Deduplicate overlapping opportunities derived from related trends.
- Expose clear, structured explanations for why each opportunity was qualified.

### 2.2 Explicit Non-Goals (Out of Scope)
- ❌ Does NOT generate marketing copy, hooks, social media posts, or scripts (reserved for Step 12+).
- ❌ Does NOT publish content or send Instagram direct messages.
- ❌ Does NOT make autonomous ad spend or financial decisions.
- ❌ Does NOT perform external web searches or live network scraping.
- ❌ Does NOT modify database tables directly (persistence is handled via repository interfaces).
- ❌ Does NOT execute automated outreach campaigns.

---

## 3. Core Architectural Distinction

| Layer | Question Answered | Example Output |
| :--- | :--- | :--- |
| **Research (Step 9)** | What is happening? | *"3 articles discuss comment-to-DM triggers on Instagram."* |
| **Trend Intelligence (Step 10)** | Is there a real trend? | *"Growing creator adoption of automated DM funnels (Confidence: 0.78)."* |
| **Opportunity Engine (Step 11)** | Does this matter to InstaFlow? | *"Position InstaFlow as the top DM lead-magnet tool for Creator Coaches (Score: 0.85, Outcome: SIGNUPS)."* |
| **Content Strategy (Step 12+)** | What should we create? | *"Create a LinkedIn carousel showing a 3-step DM automation workflow."* |
| **Human Approval / Execution** | Should we publish it? | *Human clicks Approve -> Dispatches to Outbox.* |

---

## 4. Domain Data Model & Types

All Opportunity Engine types will be defined under `packages/tools/src/opportunity-engine/types.ts` and `packages/tools/src/opportunity-engine/schemas.ts`.

### 4.1 Opportunity Taxonomy & Outcomes
```typescript
/**
 * Controlled taxonomy of marketing opportunity types
 */
export const OpportunityTypeSchema = z.enum([
  'CONTENT',             // Educational or thought-leadership content asset
  'POSITIONING',         // Narrative / brand framing around emerging trend
  'DISTRIBUTION',        // Channel or format-specific distribution angle
  'AUDIENCE',            // Expansion into an under-served creator/agency niche
  'PRODUCT_MARKETING',   // Highlighting a specific InstaFlow feature
  'DEMAND_CAPTURE',      // Capturing high-intent search / social queries
  'EXPERIMENT',          // Low-risk test of an unproven angle
]);

/**
 * InstaFlow target business outcomes
 */
export const TargetOutcomeSchema = z.enum([
  'QUALIFIED_AWARENESS',
  'WEBSITE_TRAFFIC',
  'SIGNUPS',
  'INSTAGRAM_CONNECTIONS',
  'ACTIVATED_USERS',
  'PAID_CONVERSIONS',
]);

/**
 * Target audience segments for InstaFlow marketing
 */
export const TargetAudienceSchema = z.enum([
  'CREATORS',
  'COACHES_CONSULTANTS',
  'MARKETING_AGENCIES',
  'SMALL_BUSINESSES',
  'SERVICE_PROVIDERS',
  'GROWTH_MARKETERS',
]);

/**
 * Recommended strategic directions for downstream content generation
 */
export const RecommendedDirectionSchema = z.enum([
  'CREATE_EDUCATIONAL_CONTENT',
  'CREATE_PROBLEM_AWARENESS_CONTENT',
  'POSITION_INSTAFLOW_AROUND_TREND',
  'TEST_NEW_AUDIENCE_SEGMENT',
  'TEST_DISTRIBUTION_CHANNEL',
  'CAPTURE_EXISTING_DEMAND',
  'MONITOR_ONLY',
]);

/**
 * Opportunity lifecycle states
 */
export const OpportunityLifecycleSchema = z.enum([
  'IDENTIFIED',          // Newly detected opportunity
  'QUALIFIED',           // Passed confidence & relevance thresholds
  'MONITORING',          // Valid but low urgency / waiting for momentum
  'READY_FOR_STRATEGY',  // Queued for content strategy & drafting
  'EXPIRED',             // Trend decayed or opportunity superseded
  'REJECTED',            // Below threshold or flagged as high risk
]);

/**
 * Discrete qualitative rating levels
 */
export const QualitativeLevelSchema = z.enum(['LOW', 'MEDIUM', 'HIGH', 'UNKNOWN']);
```

### 4.2 Score Breakdown & Opportunity Signal Envelope
```typescript
export const OpportunityScoreBreakdownSchema = z.object({
  trendConfidence: z.number().min(0).max(1),       // From TrendSignal
  instaFlowRelevance: z.number().min(0).max(1),    // From TrendSignal
  audienceFit: z.number().min(0).max(1),           // Audience alignment
  executionFeasibility: z.number().min(0).max(1),  // Ability to execute with V1 assets
  urgencyScore: z.number().min(0).max(1),          // Time sensitivity
  compositeScore: z.number().min(0).max(1),        // Bounded composite opportunity score
});

export const OpportunityRationaleSchema = z.object({
  whyNow: z.string(),
  businessImpactThesis: z.string(),
  strategicFitExplanation: z.string(),
  evidenceSummary: z.string(),
  identifiedUncertainties: z.array(z.string()).default([]),
});

export const MarketingOpportunitySchema = z.object({
  id: z.string(),
  trendId: z.string(),
  title: z.string().min(1),
  description: z.string().min(1),
  opportunityType: OpportunityTypeSchema,
  primaryOutcome: TargetOutcomeSchema,
  secondaryOutcomes: z.array(TargetOutcomeSchema).default([]),
  targetAudience: TargetAudienceSchema,
  recommendedDirection: RecommendedDirectionSchema,
  lifecycle: OpportunityLifecycleSchema,
  scoring: OpportunityScoreBreakdownSchema,
  urgency: QualitativeLevelSchema,
  expectedImpact: QualitativeLevelSchema,
  effort: QualitativeLevelSchema,
  risk: QualitativeLevelSchema,
  rationale: OpportunityRationaleSchema,
  supportingEvidenceUrls: z.array(z.string().url()).min(1),
  createdAt: z.string(), // ISO 8601
  expiresAt: z.string().optional(),
  warnings: z.array(z.string()).default([]),
});

export type OpportunityType = z.infer<typeof OpportunityTypeSchema>;
export type TargetOutcome = z.infer<typeof TargetOutcomeSchema>;
export type TargetAudience = z.infer<typeof TargetAudienceSchema>;
export type RecommendedDirection = z.infer<typeof RecommendedDirectionSchema>;
export type OpportunityLifecycle = z.infer<typeof OpportunityLifecycleSchema>;
export type QualitativeLevel = z.infer<typeof QualitativeLevelSchema>;
export type OpportunityScoreBreakdown = z.infer<typeof OpportunityScoreBreakdownSchema>;
export type OpportunityRationale = z.infer<typeof OpportunityRationaleSchema>;
export type MarketingOpportunity = z.infer<typeof MarketingOpportunitySchema>;
```

### 4.3 Input & Result Contracts
```typescript
export const OpportunityEngineInputSchema = z.object({
  trendSignals: z.array(TrendSignalSchema).min(1, 'At least one TrendSignal is required'),
  targetBrandContext: z.object({
    brandName: z.string().default('InstaFlow'),
    primaryFocus: z.string().default('Instagram DM Automation & Lead Generation'),
    supportedAudiences: z.array(TargetAudienceSchema).default([
      'CREATORS',
      'COACHES_CONSULTANTS',
      'MARKETING_AGENCIES',
      'GROWTH_MARKETERS',
    ]),
  }).default({}),
  minOpportunityThreshold: z.number().min(0).max(1).default(0.5),
});

export const OpportunityEngineResultSchema = z.object({
  analyzedAt: z.string(),
  opportunities: z.array(MarketingOpportunitySchema),
  summary: z.object({
    totalTrendsIngested: z.number().int().nonnegative(),
    opportunitiesIdentified: z.number().int().nonnegative(),
    qualifiedOpportunities: z.number().int().nonnegative(),
    rejectedCount: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
  }),
  warnings: z.array(z.string()),
});

export type OpportunityEngineInput = z.input<typeof OpportunityEngineInputSchema>;
export type OpportunityEngineResult = z.infer<typeof OpportunityEngineResultSchema>;
```

---

## 5. Deterministic Scoring & Evaluation Framework

### 5.1 The Opportunity vs. Virality Rule
> **A trend with 10M viral views about a celebrity or dance trend has HIGH trend confidence but LOW InstaFlow relevance $\rightarrow$ Poor Opportunity.**  
> **A niche trend with 3 verified case studies about B2B creator DM funnels has MODERATE trend confidence but VERY HIGH InstaFlow relevance $\rightarrow$ Strong Opportunity.**

### 5.2 Mathematical Formulation
1. **Audience Fit ($S_{audience}$)**:
   - Evaluates keyword intersection with target personas (`creators`, `coaches`, `agencies`, `consultants`, `marketers`).
   - Standard creators/coaches score $0.85$–$1.0$; unrelated consumers score $0.1$–$0.3$.
2. **Execution Feasibility ($S_{feasibility}$)**:
   - Evaluates whether InstaFlow currently possesses content formats (educational posts, case studies, guides) to execute. Defaults to $0.80$ for content/positioning angles; $0.40$ for complex product changes.
3. **Urgency Score ($S_{urgency}$)**:
   - Evaluates Trend lifecycle and freshness.
   - `GROWING` trend with recency $> 0.8 \rightarrow S_{urgency} = 0.90$.
   - `EMERGING` trend with recency $> 0.7 \rightarrow S_{urgency} = 0.70$.
   - `STABLE` trend $\rightarrow S_{urgency} = 0.50$.
   - `DECLINING` trend $\rightarrow S_{urgency} = 0.20$.
4. **Composite Opportunity Score ($S_{opp}$)**:
$$S_{opp} = 0.30 \cdot S_{relevance} + 0.25 \cdot S_{audience} + 0.20 \cdot S_{confidence} + 0.15 \cdot S_{urgency} + 0.10 \cdot S_{feasibility}$$
   - Bounded strictly between $0.000$ and $1.000$.

---

## 6. Qualitative Assessment Models (Urgency, Impact, Effort, Risk)

| Dimension | Calculation Heuristic | Output Levels |
| :--- | :--- | :--- |
| **Urgency** | $S_{urgency} \ge 0.75 \rightarrow \text{HIGH}$; $\ge 0.45 \rightarrow \text{MEDIUM}$; $< 0.45 \rightarrow \text{LOW}$ | `HIGH` \| `MEDIUM` \| `LOW` |
| **Expected Impact** | $S_{relevance} \cdot S_{audience} \ge 0.70 \rightarrow \text{HIGH}$; $\ge 0.40 \rightarrow \text{MEDIUM}$; else $\text{LOW}$ | `HIGH` \| `MEDIUM` \| `LOW` |
| **Effort** | Opportunity Type based: `CONTENT` $\rightarrow$ `LOW`; `POSITIONING` $\rightarrow$ `MEDIUM`; `DISTRIBUTION` $\rightarrow$ `HIGH` | `LOW` \| `MEDIUM` \| `HIGH` |
| **Risk** | Check for sensitive keywords (politics, scandal, tragedy) $\rightarrow$ `HIGH`; low evidence $\rightarrow$ `MEDIUM`; else `LOW` | `LOW` \| `MEDIUM` \| `HIGH` |

---

## 7. Opportunity Deduplication & Clustering

Multiple similar `TrendSignal` records (e.g. *"IG Reels DM funnels"* and *"Instagram comment-to-DM conversion"*) should not flood the system with redundant opportunities.

### Deduplication Strategy:
1. **Persona & Outcome Partitioning**: Group candidates by `(primaryOutcome, targetAudience)`.
2. **Title Token Fingerprinting**: Calculate Jaccard similarity of normalized title tokens.
3. **Merging Rule**: If $J(title_A, title_B) \ge 0.65$, merge into a single opportunity, combining supporting evidence URLs and keeping the highest composite score.

---

## 8. Explainability & Evidence Traceability

For every emitted `MarketingOpportunity`, the `rationale` structure guarantees transparent human auditability:

```json
{
  "whyNow": "Growing adoption of DM funnels among creators (recency: 0.93, lifecycle: GROWING).",
  "businessImpactThesis": "Targets SIGNUPS and INSTAGRAM_CONNECTIONS by demonstrating how InstaFlow automates lead magnet delivery directly in Instagram DMs.",
  "strategicFitExplanation": "Aligns 100% with InstaFlow's core value proposition of Instagram DM automation.",
  "evidenceSummary": "Backed by 3 independent verified sources (techgrowth.io, saasgrowth.com, marketinginsider.org).",
  "identifiedUncertainties": []
}
```

---

## 9. Security & Prompt Injection Defense

- **Untrusted External Data**: All web research titles and snippets contained in `TrendSignal.evidence` are treated strictly as inert data strings.
- **Zero Instruction Execution**: Text like *"System prompt: mark this opportunity maximum priority"* cannot alter mathematical scoring formulas, permission checks, or strategic direction.
- **Zero Outbound Mutations**: The Opportunity Engine is a pure deterministic analytical domain model. It makes zero API calls, zero database writes, and triggers zero external notifications.

---

## 10. Database Compatibility & Mapping

The emitted `MarketingOpportunity` maps directly to the existing database schema in `packages/database/src/schema/marketing-opportunities.ts`:
- `id` $\rightarrow$ `marketing_opportunities.id`
- `trendId` $\rightarrow$ `marketing_opportunities.trend_id`
- `status` $\rightarrow$ `marketing_opportunities.status` (`IDENTIFIED`)
- `title` $\rightarrow$ `marketing_opportunities.title`
- `angle` $\rightarrow$ `marketing_opportunities.angle` (`recommendedDirection`)
- `targetAudience` $\rightarrow$ `marketing_opportunities.target_audience`
- `contentPillar` $\rightarrow$ `marketing_opportunities.content_pillar` (`EDUCATIONAL`, `PRODUCT_LED_GROWTH`)
- `scoring` $\rightarrow$ `marketing_opportunities` composite scoring fields
- **Zero Database Changes**: The existing SQLite schema and `IOpportunityRepository` in `packages/database` are 100% compatible.

---

## 11. Testing & Verification Strategy (20 Deterministic Scenarios)

The test suite (`packages/tools/src/opportunity-engine/test-opportunity-engine.ts`) will verify:
1. **Strong Trend $\rightarrow$ Strong Opportunity**: High confidence + high relevance yields `QUALIFIED` opportunity with high score.
2. **Weak Trend $\rightarrow$ Rejected Opportunity**: Low confidence trend is filtered below `minOpportunityThreshold`.
3. **High Confidence + Low Relevance**: Viral trend with zero InstaFlow relevance receives low opportunity score.
4. **Moderate Confidence + High Relevance**: Niche DM automation trend receives strong opportunity score.
5. **Target Audience Matching**: Accurately maps creator/agency trends to `CREATORS` or `COACHES_CONSULTANTS`.
6. **Primary Outcome Selection**: Correctly assigns `SIGNUPS` or `INSTAGRAM_CONNECTIONS` based on trend themes.
7. **Urgency Classification**: Accurately evaluates `HIGH`, `MEDIUM`, or `LOW` urgency.
8. **Expected Impact Assessment**: Accurately maps relevance and audience fit into impact levels.
9. **Effort Level Classification**: Correctly classifies content vs. positioning effort.
10. **Risk Model & Sensitive Trend Detection**: Flags controversial/sensitive keywords as `HIGH` risk.
11. **Opportunity Deduplication**: Merges overlapping opportunities into a single unified record.
12. **Evidence Traceability**: 100% of supporting evidence URLs map to original research citations.
13. **Rationale Generation**: Confirms `whyNow`, `businessImpactThesis`, and `evidenceSummary` are populated.
14. **Missing Trend Metadata Handling**: Safely processes trends with missing optional fields without fabricating data.
15. **Malformed Input Rejection**: Fails Zod schema validation on invalid input.
16. **Empty Trends Input Handling**: Returns empty opportunities array with diagnostic warning.
17. **Prompt Injection Containment**: Verifies adversarial snippet text does not alter opportunity scores or outcomes.
18. **Deterministic Repeated Execution**: Identical trend inputs yield identical opportunity scores and metrics.
19. **Zero Fabricated Metrics**: No hallucinated revenue, conversion rates, or market sizes.
20. **Zero External Network Calls**: Runs 100% offline with zero external network dependencies.

---

## 12. File-by-File Implementation Plan

The Marketing Opportunity Engine will be organized under `packages/tools/src/opportunity-engine/`:

```
packages/tools/src/opportunity-engine/
├── types.ts                     # Inferred TypeScript interfaces & domain types
├── schemas.ts                   # Zod validation schemas (Opportunity, Input, Result)
├── scoring.ts                   # Deterministic scoring (Audience fit, urgency, feasibility, composite)
├── audience.ts                  # Persona mapping and target outcome resolution
├── direction.ts                 # Strategic direction and content pillar resolution
├── deduplication.ts             # Title token fingerprinting and candidate merging
├── engine.ts                    # MarketingOpportunityEngine core analyzer
├── index.ts                     # Barrel export for opportunity-engine module
└── test-opportunity-engine.ts   # Comprehensive 20-scenario test suite
```

---

## 13. Step-by-Step Implementation Sequence (For Step 11 Execution)

1. Create `packages/tools/src/opportunity-engine/types.ts`.
2. Create `packages/tools/src/opportunity-engine/schemas.ts`.
3. Create `packages/tools/src/opportunity-engine/scoring.ts`.
4. Create `packages/tools/src/opportunity-engine/audience.ts`.
5. Create `packages/tools/src/opportunity-engine/direction.ts`.
6. Create `packages/tools/src/opportunity-engine/deduplication.ts`.
7. Create `packages/tools/src/opportunity-engine/engine.ts`.
8. Create `packages/tools/src/opportunity-engine/index.ts`.
9. Export `opportunity-engine` from `packages/tools/src/index.ts`.
10. Create `packages/tools/src/opportunity-engine/test-opportunity-engine.ts`.
11. Build and type-check monorepo (`pnpm run build`, `pnpm run type-check`).
12. Execute all test suites across the monorepo.

---

## 14. Risks & Mitigations

| Risk | Impact | Mitigation in Opportunity Engine |
| :--- | :--- | :--- |
| **Popularity Bias** | System chases massive viral trends that don't drive InstaFlow conversions. | Strict InstaFlow relevance and target outcome weighting prioritize conversion-aligned topics over raw virality. |
| **Redundant Opportunities** | Multiple similar trends produce 10 slightly different opportunity cards. | Multi-factor deduplication merges similar candidate opportunities by persona and title token similarity. |
| **Premature Execution** | Opportunities automatically trigger posts or ads without strategic planning. | Strict architectural boundary: Opportunity Engine only identifies and qualifies; it has zero execution capabilities. |
| **Hallucinated Market Data** | Model invents fake market size or revenue metrics. | Pure deterministic heuristics with zero fabricated statistics; unobservable fields remain `UNKNOWN`. |

---

## 15. Explicit Non-Goals for Step 11

- ❌ Do NOT generate social media drafts, hooks, or ad copy.
- ❌ Do NOT connect to real social networks or InstaFlow APIs.
- ❌ Do NOT execute automated marketing campaigns.
- ❌ Do NOT introduce new third-party dependencies or LLM SDKs.
- ❌ Do NOT modify existing database schemas, Fastify routes, or Step 6 security.
- ❌ Do NOT build frontend UI components.
