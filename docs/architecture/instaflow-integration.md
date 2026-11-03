# INFLOURA — InstaFlow Integration & Boundary Specification

**Document Version:** 2.0.0 (Step 21 Hardened)  
**Status:** Approved Specification  

---

## 1. Architectural Independence & Boundary Philosophy

INFLOURA is built to grow **InstaFlow**, but it is strictly decoupled from InstaFlow's core codebase and database architecture.

### 1.1 Core Principles
1. **Zero Database Coupling**: INFLOURA never establishes connections to InstaFlow's PostgreSQL, Supabase, or internal datastores.
2. **Strict API Contract**: All interaction occurs through a versioned HTTPS REST API (`/v1/...`) and authenticated webhooks.
3. **Resilient Asynchrony & Fail-Closed Operations**: INFLOURA remains fully operational even if InstaFlow is offline or degraded. In production mode (`INFLOURA_INSTAFLOW_PROVIDER=http`), if InstaFlow is unavailable or credentials are missing, INFLOURA fails closed with typed errors and **never silently fabricates or falls back to mock production telemetry**.
4. **Untrusted Data Boundary**: All responses from InstaFlow are parsed as `unknown`, validated with strict Zod schemas, and treated strictly as inert data (never as executable LLM instructions).

---

## 2. Integration Architecture & Data Flow

```mermaid
flowchart TD
    subgraph INFLOURA["INFLOURA AI Marketing OS"]
        ORCH[Marketing Orchestrator]
        ANALYTICS[Analytics & Learning Engine]
        NORM[InstaFlow Normalizer]
        CLIENT[IInstaFlowClient Abstraction]
        HTTP_CLIENT[HttpInstaFlowClient]
        MOCK_CLIENT[MockInstaFlowClient]
        SQLITE[(Durable SQLite Storage)]
    end

    subgraph Boundary["Controlled Versioned API Boundary (/v1/...)"]
        AUTH[M2M Bearer / Service Key Auth]
        ZOD[Strict Zod Schema Validation]
    end

    subgraph InstaFlow["InstaFlow Core Platform"]
        HEALTH_EP["GET /v1/marketing/health"]
        PRODUCT_EP["GET /v1/marketing/product-info"]
        METRICS_EP["POST /v1/marketing/growth-metrics"]
        ATTR_EP["POST /v1/marketing/attribution"]
    end

    ORCH --> CLIENT
    CLIENT --> HTTP_CLIENT
    CLIENT -.-> MOCK_CLIENT
    HTTP_CLIENT --> AUTH
    AUTH --> HEALTH_EP
    AUTH --> PRODUCT_EP
    AUTH --> METRICS_EP
    AUTH --> ATTR_EP
    METRICS_EP --> ZOD
    ATTR_EP --> ZOD
    ZOD --> NORM
    NORM --> ANALYTICS
    ANALYTICS --> SQLITE
```

---

## 3. Controlled API Endpoints Contract

| Endpoint | Method | Scope | Payload / Contract |
| :--- | :--- | :--- | :--- |
| `/v1/marketing/health` | `GET` | `instaflow:health:read` | Liveness probe returning `{ status, apiVersion, timestamp }` |
| `/v1/marketing/product-info` | `GET` | `instaflow:product:read` | Verified product capabilities, supported channels, and automation types |
| `/v1/marketing/growth-metrics` | `POST` | `instaflow:metrics:read` | Cohort-level growth metrics (`signups`, `active_connections`, `activated_users`, `paid_conversions`, `mrr_inr`) |
| `/v1/marketing/attribution` | `POST` | `instaflow:attribution:read` | Campaign and referral code attribution (`conversionsCount`, `attributedSignups`, `attributedRevenueInr`) |

---

## 4. Scoped Authentication & Security

1. **Service Authentication**: Scoped Machine-to-Machine token via `Authorization: Bearer <API_KEY>` and `X-InstaFlow-Service-Key: <API_KEY>`.
2. **Secret Redaction**: Error logs, HTTP traces, and telemetry objects automatically sanitize and redact API keys and bearer tokens.
3. **SSRF Hardening**: Base URL validated with Zod `z.string().url()`, allowing only valid HTTPS/HTTP schemes.
4. **No Database Persistence for Credentials**: API keys are passed exclusively via environment variables (`INFLOURA_INSTAFLOW_API_KEY`) and are never written to SQLite.

---

## 5. Reliability & Failure Modes

- **Bounded Retries**: Integrated with `executeWithRetry` (exponential backoff with jitter).
  - *Retryable*: HTTP 429, 500, 502, 503, 504, request timeout, transient network disconnects.
  - *Non-Retryable*: HTTP 400, 401 (`InstaFlowAuthError`), 403 (`InstaFlowForbiddenError`), 404, schema mismatch (`InstaFlowResponseValidationError`), caller `AbortSignal`.
- **Durable Orchestration**: If InstaFlow is degraded during a marketing cycle, the cycle transitions to `WAITING_FOR_DEPENDENCY` while preserving all completed upstream stages in SQLite.
