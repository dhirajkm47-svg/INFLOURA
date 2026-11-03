# INFLOURA — Architecture Overview

**Document Version:** 1.0.0  
**Status:** Approved Specification  

---

## 1. High-Level System Topology

INFLOURA is designed as an autonomous, modular AI marketing operating system built on a lightweight, decoupled stack. It runs locally in V1 to achieve a strict ₹0 software and infrastructure cost while remaining enterprise-ready for future cloud scaling.

```mermaid
flowchart TD
    subgraph ClientLayer["Presentation Layer (apps/web)"]
        UI[React + Vite Dashboard]
        AQ[Human Approval Queue]
        TE[Trend Explorer]
    end

    subgraph APILayer["Orchestration Layer (apps/api)"]
        REST[REST API Endpoints]
        SSE[SSE Stream Emitter]
        SCHED[Embedded Cron Scheduler]
    end

    subgraph AgentLayer["Agent Engine (packages/agent-runtime)"]
        AR[Agent Runtime Coordinator]
        HA[Hermes / LLM Adapter]
        PE[Prompt & Context Manager]
    end

    subgraph ToolLayer["Capabilities Layer (packages/tools)"]
        TR[Tool Registry & Sandboxing]
        T_SCRAPE[Trend Scraper Tool]
        T_SCORE[Opportunity Scorer Tool]
        T_DRAFT[Content Draft Tool]
        T_PUB[Channel Publisher Adapter]
    end

    subgraph StorageLayer["Data & Persistence Layer (packages/database)"]
        SQLITE[(SQLite Database - WAL Mode)]
        FS[(Local File Storage - .infloura/storage)]
        MEM[(Marketing Memory Store)]
        OBX[(Durable Outbox Queue)]
    end

    subgraph ExternalBoundary["Controlled External Boundaries"]
        INSTAFLOW[InstaFlow REST API]
        CHANNELS[Social Channels & Web]
    end

    UI <-->|HTTP / SSE| REST
    REST <--> AR
    AR <--> HA
    AR <--> TR
    TR --> T_SCRAPE & T_SCORE & T_DRAFT & T_PUB
    REST <--> SQLITE
    AR <--> MEM
    SCHED --> AR
    T_PUB -. Requires Approval .-> AQ
    AQ -->|User Sign-off| T_PUB
    OBX -. Async Worker .-> INSTAFLOW
    T_PUB -. External Publish .-> CHANNELS
```

---

## 2. Subsystem Boundaries & Responsibilities

| Subsystem | Package / App | Primary Responsibilities |
| :--- | :--- | :--- |
| **Approval & Dashboard UI** | `apps/web` | Render human review queue, display trend opportunities, provide inline copy editors, and present campaign analytics. |
| **API & Job Orchestrator** | `apps/api` | Handle HTTP client requests, manage SSE connection streams, run background cron jobs, and expose REST endpoints. |
| **Agent Runtime Engine** | `packages/agent-runtime` | Manage the single primary agent's execution loop, coordinate LLM inference via decoupled adapters (including Hermes), and manage conversation memory. |
| **Tool Sandbox & Registry** | `packages/tools` | Register deterministic tools and skills, validate inputs, enforce execution timeouts, and halt unauthorized external actions. |
| **Data & Storage Layer** | `packages/database` | Provide strongly typed repository access to SQLite, manage schema migrations, maintain the durable outbox queue, and interface with local filesystem storage. |
| **Contracts & Shared Types** | `packages/schemas` | House all Zod schemas and TypeScript domain types shared across the frontend, backend, tools, and agent runtime. |
| **Core Utilities** | `packages/shared` | Provide shared error definitions, logging utilities, constants, and cryptographic helper functions. |

---

## 3. Monorepo Package Dependency Graph

```mermaid
graph TD
    shared["@infloura/shared"]
    schemas["@infloura/schemas"]
    database["@infloura/database"]
    tools["@infloura/tools"]
    runtime["@infloura/agent-runtime"]
    api["@infloura/api (app)"]
    web["@infloura/web (app)"]

    schemas --> shared
    database --> schemas
    database --> shared
    tools --> schemas
    tools --> shared
    runtime --> schemas
    runtime --> shared
    runtime --> tools
    api --> shared
    api --> schemas
    api --> database
    api --> tools
    api --> runtime
    web --> shared
    web --> schemas
```

---

## 4. Architectural Invariants

1. **Strict Separation of Concerns**: Applications (`apps/*`) depend on library packages (`packages/*`), but packages never depend on applications or circular dependencies.
2. **Deterministic Security Boundary**: All tools with external side effects require valid human approval tokens before executing.
3. **Resilient Local Execution (₹0 V1 Cost)**: The entire stack can be launched on a developer machine using local SQLite and filesystem storage with zero cloud dependencies.
4. **Decoupled Agent Runtime**: Domain services remain completely agnostic of underlying LLM or agent frameworks (such as Hermes).
