# INFLOURA — Product Requirements Document (PRD)

**Document Version:** 1.0.0  
**Status:** Approved Specification  
**Target Milestone:** V1 Launch (₹0 Initial Software/Infrastructure Cost)  

---

## 1. Product Vision & Mission

### 1.1 Product Vision
INFLOURA is an autonomous AI marketing operating system designed to automate marketing intelligence, content strategy formulation, copy generation, and audience growth with deep domain awareness.

### 1.2 Mission Statement
INFLOURA’s singular mission is to **grow InstaFlow** into a market-leading platform by identifying high-intent marketing opportunities, producing on-brand marketing assets, and executing data-driven distribution strategies, while maintaining complete operational and architectural independence.

---

## 2. Business Objectives & Growth Targets

1. **Grow InstaFlow User Acquisition**: Consistently generate qualified awareness, inbound traffic, and conversion leads for the InstaFlow product.
2. **Autonomous Market Research & Signal Discovery**: Monitor competitor activities, social trends, creator pain points, and niche conversations 24/7 without requiring continuous human prompt engineering.
3. **High-Velocity Content Engine**: Reduce the cycle time for high-quality marketing campaigns from days to under 30 minutes, keeping human attention focused on high-leverage strategic approval.
4. **Strict ₹0 Initial Software/Infrastructure Cost**: Build and operate the V1 entirely on local workstation resources, open-source runtimes, local embedded storage, and tightly budgeted LLM token allocations.

---

## 3. Target User Personas

| Persona | Role | Core Responsibility | Needs from INFLOURA |
| :--- | :--- | :--- | :--- |
| **Growth Lead / Founder** | Primary Operator | Strategy, positioning, distribution, and product metrics. | High-confidence marketing recommendations, concise approval workflows, measurable referral attribution. |
| **Marketing Operator** | Content Manager | Creative review, copywriting polish, brand consistency. | Fast draft editing, multi-format previews (X threads, LinkedIn posts, Instagram carousels/reels), transparent rationale for trend selections. |

---

## 4. Core Problem Statement

Lean software teams face a persistent bottleneck in organic distribution:
- **Trend Lag**: By the time viral hooks or industry discussions are manually spotted, the window of maximum organic reach has closed.
- **Context Fragmentation**: Content creation tools have no persistent memory of past post performance, brand guidelines, or product value props.
- **Operational Drag**: Switching between research tools, copywriting assistants, image tools, and schedulers introduces high friction and inconsistent execution.
- **Uncontrolled Automation Risks**: Generic autonomous agents often hallucinate facts, violate brand tone, or execute unverified external actions without human safety boundaries.

INFLOURA solves this by combining continuous background trend intelligence, deterministic scoring heuristics, persistent marketing memory, and a mandatory **Human-in-the-Loop (HITL)** approval gate.

---

## 5. End-to-End User Workflows & Core Capabilities

```mermaid
flowchart TD
    A[Trend Intelligence & Signal Ingestion] --> B[Opportunity Engine & Scoring]
    B --> C[Content Strategy & Calendar Planning]
    C --> D[Multi-Format Content Generation]
    D --> E[Human Approval Queue]
    E -- Rejected / Edit Needed --> D
    E -- Approved --> F[Execution & Distribution Engine]
    F --> G[Analytics, Feedback & Attribution]
    G --> H[Marketing Memory Update]
    H --> B
```

### 5.1 Trend Intelligence
- Continuous ingestion of organic signals (industry discussions, competitor announcements, hashtag velocity, keyword breakouts).
- Normalization and deduplication of external data feeds.
- Identification of recurring audience pain points relevant to InstaFlow's core value proposition.

### 5.2 Opportunity Engine
- Evaluation of ingested signals using a composite scoring model:
  $$\text{Opportunity Score} = w_1 \cdot \text{Relevance} + w_2 \cdot \text{Virality Potential} + w_3 \cdot \text{Feasibility} + w_4 \cdot \text{InstaFlow Alignment}$$
- Filtering out low-signal noise and ranking high-leverage marketing angles.

### 5.3 Content Strategy
- Automated synthesis of weekly and daily campaign themes based on ranked opportunities.
- Balancing content pillars: Educational (How-Tos), Product-Led Growth (Feature Spotlights), Thought Leadership, and Direct Conversion.

### 5.4 Content Generation
- Context-aware generation of publication-ready drafts across target formats:
  - Short-form video scripts (Reels / TikTok / Shorts)
  - Social media carousels and multi-slide breakdowns
  - High-engagement text threads (X / LinkedIn)
  - Announcement copy and release notes
- Injection of verified brand voice guidelines and historical top-performing hook frameworks.

### 5.5 Human Approval (HITL)
- Dedicated review queue presenting:
  - The complete content draft and visual layout hints
  - The originating trend source and rationale
  - Expected target audience and target platform
  - One-click actions: **Approve**, **Reject with Feedback**, **Direct Edit & Approve**, or **Regenerate**.

### 5.6 Execution
- Dispatch of approved assets to distribution channels via controlled channel adapters.
- Staged execution state machine ensuring zero unapproved external calls.

### 5.7 Analytics & Feedback Loop
- Performance metric tracking (impressions, engagement rate, click-throughs, referral signups).
- Post-mortem correlation between initial opportunity scores and actual performance.

### 5.8 Marketing Memory
- Persistent storage of:
  - Brand voice rules, forbidden terms, and tone dos/don'ts.
  - Historical hook performance matrix (which templates converted best).
  - Target audience objections and validated resonance points.

---

## 6. InstaFlow Relationship & Boundary Contract

INFLOURA is **not** an internal module or feature of InstaFlow. It is an independent marketing operating system acting on InstaFlow's behalf.

```mermaid
flowchart LR
    subgraph INFLOURA["INFLOURA Operating System (Autonomous)"]
        A[Agent Runtime & Memory]
        B[Content & Approval Engine]
        C[SQLite Local Storage]
    end

    subgraph Boundary["Controlled Network Boundary"]
        D[HTTPS REST API / Webhook Broker]
    end

    subgraph InstaFlow["InstaFlow Application (Separate System)"]
        E[InstaFlow Backend]
        F[InstaFlow Production Database]
    end

    INFLOURA <--> D
    D <--> InstaFlow
```

### 6.1 Architectural Independence Invariants
1. **Zero Database Sharing**: INFLOURA has zero access, credentials, or network paths to InstaFlow's internal database (Postgres, Supabase, or others).
2. **API-Only Communication**: All telemetry ingestion (e.g., active user counts, referral conversions) and actions happen over authenticated, versioned REST/Webhook boundaries.
3. **Independent Availability**: If InstaFlow is down or undergoing maintenance, INFLOURA operates without interruption (performing research, drafting content, updating memory, and queueing actions).

---

## 7. V1 Scope vs. Explicit Non-Goals

### 7.1 In Scope (V1)
- **Monorepo Foundation**: pnpm workspaces with strict TypeScript project references.
- **Frontend App (`apps/web`)**: React + Vite single-page application for the approval queue, trend explorer, and content editor.
- **Backend App (`apps/api`)**: Node.js + TypeScript REST service for orchestration, scoring, and workflow management.
- **Single Primary Agent Architecture**: One central agent equipped with modular tools and skills (Trend Analyzer, Copywriter, Review Gatekeeper).
- **Embedded V1 Storage**: SQLite in WAL mode for all metadata, memory, and state; local filesystem for media assets.
- **Agent Runtime Abstraction**: Decoupled interface supporting local LLM execution or Hermes backend behind an adapter.
- **Durable Approval State Machine**: Full audit trail for every state transition.

### 7.2 Explicit Non-Goals (V1)
- **No Direct InstaFlow DB Queries**: Strict enforcement of API-only boundaries.
- **No Autonomous Unapproved External Publishing**: All public distribution requires human sign-off.
- **No Multi-Agent Swarms / Complex Multi-Agent Debates**: A single structured agent with clear tool definitions is mandatory for V1 predictability and cost control.
- **No Paid Cloud Infrastructure for V1**: No Supabase instances, managed PostgreSQL clusters, or AWS S3 buckets in V1.
- **No Complex Enterprise Multi-Tenancy**: Single-tenant deployment tailored for InstaFlow growth.

---

## 8. Success Metrics & KPIs

| Metric | Target (V1) | Measurement Method |
| :--- | :--- | :--- |
| **Trend-to-Draft Latency** | $\le 30$ minutes | Time from signal ingestion to draft available in Approval Queue |
| **Approval Acceptance Rate** | $\ge 70\%$ | Ratio of approved drafts (with $\le 10\%$ edits) to total proposals |
| **Zero Unauthorized Actions** | $100\%$ compliance | Exact count of external publish calls made without valid human approval token |
| **V1 Infrastructure Run Cost** | ₹0 | Zero recurring cloud database or hosting bills for V1 local tier |
| **InstaFlow Referral Growth** | Measurable upward trend | Attributed traffic from INFLOURA-generated campaigns |

---

## 9. Autonomy Boundaries & Security Guardrails

### 9.1 Autonomy Tiers

| Tier | Category | Autonomy Level | Examples |
| :--- | :--- | :--- | :--- |
| **Tier 1: Read & Analyze** | Research / Ingestion | **Fully Autonomous** | Web scraping, reading RSS feeds, calculating trend scores. |
| **Tier 2: Synthesize & Plan** | Ideation / Draft Generation | **Fully Autonomous** | Generating campaign outlines, writing copy variations, updating internal memory. |
| **Tier 3: Internal State Changes** | Local Organization | **Fully Autonomous** | Organizing drafts, scheduling candidate slots, archiving rejected concepts. |
| **Tier 4: External Mutations** | Distribution / Publishing | **Strictly Blocked (HITL Required)** | Posting to social channels, sending external notifications, modifying live assets. |

---

## 10. Failure Modes & Resiliency Scenarios

1. **InstaFlow API Unavailability**:
   - *Impact*: Inability to fetch live product telemetry or submit referral campaign updates.
   - *Mitigation*: INFLOURA transitions to offline mode, stores outgoing payloads in an SQLite durable outbox, and continues trend research and drafting unhindered.
2. **LLM Provider Outage or Rate Limit**:
   - *Impact*: Content generation or scoring temporarily stalls.
   - *Mitigation*: Graceful retry with exponential backoff; local error logging; existing drafts in approval queue remain fully accessible for human review and editing.
3. **Corrupted Local Ingestion Feeds**:
   - *Impact*: Malformed external trends.
   - *Mitigation*: Strict Zod schema validation; invalid feeds are isolated to an error table without terminating the agent runtime.
