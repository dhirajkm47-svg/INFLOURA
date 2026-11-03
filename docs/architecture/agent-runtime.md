# INFLOURA — Agent Runtime Architecture

**Document Version:** 1.0.0  
**Status:** Approved Specification  

---

## 1. Overview & Decoupling Philosophy

The `packages/agent-runtime` package encapsulates the cognitive engine of INFLOURA. To avoid tight coupling to external libraries or experimental frameworks, INFLOURA defines an abstract runtime contract. 

Whether backed by **Hermes**, a local LLM runner (e.g. Ollama), or a cloud API (e.g. Claude/OpenAI), the application domain interacts strictly with this abstraction.

```mermaid
flowchart TD
    subgraph Domain["INFLOURA Application Core"]
        ORCH[Marketing Campaign Orchestrator]
    end

    subgraph RuntimePackage["@infloura/agent-runtime"]
        IFACE[IAgentRuntime Interface]
        CTR[Single Primary Agent Coordinator]
        CTX[Context & Memory Manager]
        SANDBOX[Tool Execution Sandbox]
        
        subgraph Adapters["Runtime Adapter Layer"]
            HERMES[HermesAgentAdapter]
            DIRECT[DirectLLMAdapter]
            MOCK[MockTestAdapter]
        end
    end

    subgraph ToolsPackage["@infloura/tools"]
        T_REG[Tool Registry]
    end

    ORCH --> IFACE
    IFACE <--> CTR
    CTR <--> CTX
    CTR <--> SANDBOX
    SANDBOX <--> T_REG
    CTR <--> Adapters
```

---

## 2. Core Interface Contracts

### 2.1 `IAgentRuntime`
The foundational contract implemented by all agent execution backends:

```typescript
export interface AgentMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  toolCallId?: string;
  metadata?: Record<string, unknown>;
}

export interface AgentContext {
  sessionId: string;
  campaignId?: string;
  messages: AgentMessage[];
  maxTurns: number;
  temperature?: number;
  tokenBudget?: number;
}

export interface AgentExecutionResult {
  sessionId: string;
  status: 'SUCCESS' | 'HITL_REQUIRED' | 'MAX_TURNS_EXCEEDED' | 'ERROR';
  finalResponse?: string;
  actionRequests?: PendingActionRequest[];
  totalTokensUsed: number;
  durationMs: number;
}

export interface IAgentRuntime {
  executeSession(context: AgentContext, tools: ITool[]): Promise<AgentExecutionResult>;
  streamSession(context: AgentContext, tools: ITool[]): AsyncIterable<AgentStreamChunk>;
}
```

### 2.2 `ITool` and `ISkill`
- **Tool**: A single atomic function with strict Zod input/output schemas (e.g. `scrape_feed`, `calculate_score`).
- **Skill**: A logical bundle of related tools and prompt directives targeting a specialized marketing task (e.g. `TrendDiscoverySkill`, `CopywritingSkill`).

```typescript
export interface ISkill {
  name: string;
  description: string;
  systemPromptAddendum: string;
  tools: ITool[];
}
```

---

## 3. Hermes Integration & Adapter Architecture

When utilizing Hermes as the agent infrastructure:
1. **Encapsulation**: Hermes CLI / SDK calls are restricted entirely within `HermesAgentAdapter`.
2. **Standardized Translation**:
   - `AgentContext` is transformed into Hermes session parameters.
   - Hermes tool execution events are intercepted and routed through INFLOURA's `ToolSandbox`.
   - Hermes execution logs are parsed into standard `@infloura/schemas` domain events.
3. **Pluggable Replacement**: If Hermes is substituted with native tool calling or an alternate engine, no changes are required in `apps/api` or `apps/web`.

---

## 4. Tool Sandboxing & Error Containment

To ensure system stability, every tool execution adheres to the following sandboxing protocol:

```mermaid
sequenceDiagram
    participant Agent as Primary Agent
    participant Sandbox as Tool Sandbox
    participant Tool as Target Tool (e.g. WebScraper)
    participant Auth as Approval Gate

    Agent->>Sandbox: invokeTool(toolName, args)
    Sandbox->>Sandbox: Validate args via Zod Schema
    alt Validation Fails
        Sandbox-->>Agent: Return SchemaValidationError (No Throw)
    else Validation Passes
        alt SafetyTier == EXTERNAL_ACTION
            Sandbox->>Auth: Check Approval Token
            alt No Valid Approval
                Sandbox-->>Agent: Return HITL_PENDING Action
            else Approved
                Sandbox->>Tool: Execute with AbortSignal Timeout
                Tool-->>Sandbox: Result
                Sandbox-->>Agent: Execution Result
            end
        else SafetyTier == READ_ONLY / INTERNAL
            Sandbox->>Tool: Execute with AbortSignal Timeout
            alt Tool Throws / Timeouts
                Sandbox-->>Agent: Return Structured ToolError (Process stays alive)
            else Success
                Tool-->>Sandbox: Result
                Sandbox-->>Agent: Execution Result
            end
        end
    end
```

---

## 5. Single Primary Agent vs Multi-Agent Swarms (V1 Design Decision)

### 5.1 Why a Single Primary Agent for V1?
1. **Predictability**: Linear execution chains with clear decision logs.
2. **Cost Efficiency**: Multi-agent debates multiply LLM token consumption by $3\times$ to $5\times$, directly conflicting with the ₹0 V1 cost goal.
3. **Debugging Simplicity**: Every decision step can be inspected in the database session log without complex distributed state reconciliation.

### 5.2 Dynamic Skill Loading
Instead of spawning multiple autonomous agents, the Single Primary Agent dynamically activates specialized **Skills** depending on the workflow phase:
- **Phase 1 (Research)**: Activates `TrendDiscoverySkill` (Scrapers, Keyword Analyzers).
- **Phase 2 (Strategy)**: Activates `OpportunityScoringSkill` (Heuristic and Alignment Evaluators).
- **Phase 3 (Creation)**: Activates `CopywritingSkill` (Brand Voice injector, Carousel formatter).
