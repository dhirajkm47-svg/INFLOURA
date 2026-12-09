# INFLOURA — AI VIDEO EDITING V1 M6 ARCHITECTURE & IMPLEMENTATION PLAN

**Task ID:** `INFLOURA-AI-VIDEO-EDITING-V1-M6-PLAN-001`  
**Mode:** `/plan` (Strictly Read-Only Architecture & Implementation Planning)  
**Repository:** `C:\Users\dhira\Downloads\infloura-clean-recovery`  
**Branch:** `fix/cors-origin-allowlist`  
**Verified HEAD:** `fcd405ca12e662cb06c5617da506faab1f9bc807`  
**SQLite Schema Version:** `PRAGMA user_version = 64`

---

## Classification Legend

- **ALREADY IMPLEMENTED:** Verified directly in the current repository.
- **PROPOSED:** M6 architectural design to be built on top of M1–M5.
- **MISSING:** Capability or wiring not yet present in the codebase.
- **UNVERIFIED:** External/runtime behavior not empirically tested in this environment (e.g., live OmniRoute vision/model quirks, live FFmpeg binary execution).
- **DEFERRED:** Explicitly out of scope for M6 (belongs to M7+ or future phases).

---

## 1. Verified Repository Baseline

- **Branch / HEAD:** `fix/cors-origin-allowlist` at `fcd405ca12e662cb06c5617da506faab1f9bc807` (pre-existing contributor working tree preserved).
- **M1–M5 State:** All M1–M5.4 + M5 Post-Closure Hardening implemented and verified (`PRAGMA user_version = 64`, `1390/1390` monorepo tests passing, all 5 `tsc --noEmit` checks passing).
- **Safety Invariants:** `VideoEditingWorker.enabled = false`, `INSTAGRAM_EXECUTION_ENABLED=false`, `INSTAGRAM_EXECUTION_MODE=MOCK`, `INFLOURA_INSTAFLOW_PROVIDER=mock`, `render.yaml` and `.env.example` untouched.

---

## 2. Existing Component Inventory

| Layer | Existing Component (**ALREADY IMPLEMENTED**) | Relevance to M6 |
|---|---|---|
| **Shared Transport** | `OpenAICompatibleTransport` (`packages/shared/src/openai-compatible-transport.ts`) | Text-only OpenAI-compatible HTTP client with HTTPS enforcement, `SecretSanitizer`, 2 MiB response cap, typed errors (`AUTH`, `RATE_LIMIT`, `TIMEOUT`, `MALFORMED`, `CONTEXT_LIMIT`), retries, and `response_format: { type: 'json_object' }`. |
| **Agent Runtime** | `OpenAICompatibleLLMProvider`, `OllamaLLMProvider`, `MockLLMProvider`, `createAgentLLMProvider` (`packages/agent-runtime/src/llm/`) | Supports `omniroute` / `openai_compatible` / `ollama` / `mock`, `ILLMProvider` contract, token usage (`LLMUsageMetrics`). **MISSING:** No production call site in `apps/api` or video editing. |
| **Content Generation** | `OpenAICompatibleContentGenerationProvider`, `createContentGenerationProvider` (`packages/tools/src/content-generation/`) | Separate `IContentGenerationProvider` for scripts/captions (`supportsJsonResponseFormat` flag). **MISSING:** Not wired to video scene planning. |
| **Schemas** | `VideoEdlV1Schema`, `EdlProfileSchema`, `framesToMs`, `msToFrames`, `MediaAssetSchema`, `VerifiedMediaMetadataSchema` (`packages/schemas/src/`) | Deterministic integer-frame EDL contract & verified source metadata (`durationMs`, `width`, `height`, `fps`, `videoCodec`, `audioCodec`). |
| **Database** | `SqliteVideoProjectRepository`, `SqliteVideoEdlRepository`, `SqliteMediaAssetRepository`, `SqliteContentDraftRepository` (`packages/database/src/`) | Workspace-scoped projects, immutable EDL revisions, validated project-linked assets, content drafts/briefs. |
| **Compiler & Renderer** | `VideoEdlCompiler`, `VideoProjectRenderService`, `VideoEditingRenderProcessor`, `VideoEditingWorker` (`packages/tools/src/media-generation/`) | Deterministic EDL-to-FFmpeg compiler and lease-fenced render worker (disabled by default). |
| **API Security** | `requireAuth`, `requireWorkspaceMembership`, `SqliteWorkspaceAuthorizationService` (`apps/api/src/security/`) | Trusted `request.workspaceContext` (`OPERATOR` / `VIEWER` RBAC). |

---

## 3. Architecture Diagram (**PROPOSED**)

```mermaid
flowchart TD
    Op["Operator / Client"] -->|"POST /v1/video-projects/:id/ai-plan"| API["Fastify API (OPERATOR Auth + Idempotency)"]
    API -->|"Enqueue durable planning job"| PlanDB[("video_ai_planning_jobs\nvideo_scene_plans")]
    Worker["AiScenePlanningWorker\n(Disabled by default)"] -->|"Claim + lease fence"| PlanDB
    Worker -->|"Load brief/draft + linked VALIDATED assets"| Repos["Project / Draft / Asset Repos"]
    Worker -->|"Text prompt + verified asset catalog"| Omni["OmniRoute / ILLMProvider\n(OpenAICompatibleTransport)"]
    Omni -->|"Structured JSON ScenePlanV1"| Validator["ScenePlanValidator\n(Zod + Asset/Workspace Verification)"]
    Validator -->|"Convert ScenePlanV1 -> candidate VideoEdlV1"| Converter["ScenePlanToEdlConverter"]
    Converter -->|"Validate via M5 VideoEdlCompiler"| Compiler["VideoEdlCompiler (Dry-Run)"]
    Compiler -->|"Save as draft EDL revision (NEVER auto-render)"| EdlDB[("video_project_edls\n(is_current = 0 or draft)")]
    Op -->|"Review / Edit / Accept"| ReviewAPI["PUT /v1/video-projects/:id/edl\nPOST /v1/video-projects/:id/render"]
```

---

## 4. Scene-Plan Schema Proposal (**PROPOSED**)

Create `packages/schemas/src/video-scene-plan.ts`:

- **`ScenePlanV1Schema`**:
  - `schemaVersion`: `z.literal('1.0')`
  - `projectId`: `IdSchema`, `workspaceId`: `IdSchema`, `planRevision`: `z.number().int().min(1)`
  - `promptVersion`: `z.string().min(1)` (e.g., `'scene-planner-v1.0'`)
  - `profile`: `EdlProfileSchema` (`REEL_9_16`, `SHORT_9_16`, `LINKEDIN_4_5`, `YOUTUBE_16_9`)
  - `targetDurationMs`: `z.number().int().positive()`
  - `narrativeSummary`: `z.string().min(1).max(1000)`
  - `scenes`: `z.array(SceneProposalV1Schema).min(1).max(50)`
  - `audioPlan`: `{ voiceoverAssetId?: IdSchema, backgroundMusicAssetId?: IdSchema, duckingEnabled: boolean, rationale: string }`
- **`SceneProposalV1Schema`**:
  - `sceneId`: `IdSchema`
  - `orderIndex`: `z.number().int().min(0)`
  - `narrativePurpose`: `z.enum(['HOOK', 'PROBLEM', 'SOLUTION', 'PROOF', 'CTA', 'TRANSITION_BEAT'])`
  - `startFrame`: `z.number().int().min(0)`, `endFrame`: `z.number().int().positive()`
  - `scriptSegment`: `z.string().max(1000)`
  - `visualIntent`: `z.string().min(1).max(500)`
  - `shotType`: `z.enum(['CLOSE_UP', 'MEDIUM', 'WIDE', 'SCREEN_RECORDING', 'B_ROLL', 'TITLE_CARD'])`
  - `cameraMovement`: `z.enum(['STATIC', 'PAN', 'ZOOM_IN', 'ZOOM_OUT', 'HANDHELD']).default('STATIC')`
  - `suggestedAssetId`: `IdSchema` (must exist in the project's verified asset catalog)
  - `suggestedSourceInFrame`: `z.number().int().min(0)`
  - `suggestedSourceOutFrame`: `z.number().int().positive()`
  - `transitionToNext`: `{ type: z.enum(['NONE', 'CROSSFADE']), durationFrames: z.number().int().min(0) }`
  - `subtitleOverlayText`: `z.string().max(300).optional()`
  - `confidence`: `z.number().min(0).max(1)`
  - `explanation`: `z.string().min(1).max(500)`

---

## 5. AI-to-EDL Conversion Design (**PROPOSED**)

1. **Inputs:** Authorized project + optional `ContentDraft` + brief/tone/audience + **verified catalog of linked `VALIDATED` + `COMMITTED` assets** (with `id`, `mediaKind`, `originalFilename`, `durationMs`, `width`, `height`, `fps`, `audioCodec` — never raw filesystem paths).
2. **LLM Output Validation:** Parse JSON response with `ScenePlanV1Schema.safeParse()`. If malformed or schema-invalid, fail or retry once with structured error feedback; never coerce invalid timestamps.
3. **Repository Asset Verification:** Verify every `suggestedAssetId` and `audioPlan` asset ID exists in `video_project_assets` for `(projectId, workspaceId)`, is `VALIDATED + COMMITTED`, and has `suggestedSourceOutFrame` within `metadataJson.durationMs`.
4. **Deterministic Conversion (`ScenePlanToEdlConverter`):**
   - Converts `ScenePlanV1` into candidate `VideoEdlV1` using `EDL_PROFILE_DEFAULTS[profile]`, rational `fpsNum/fpsDen`, contiguous/crossfade timeline math, `COVER_CENTER` / `CONTAIN_PAD` scaling, audio tracks, and inline subtitle cues.
5. **M5 Dry-Run Compilation:** Run `VideoEdlCompiler.compile()` on the candidate EDL to guarantee 100% compatibility with M5 before saving.
6. **Non-Destructive Persistence:** Save validated scene plan in `video_scene_plans` and optionally save the candidate EDL only when explicitly accepted by an operator (or as an explicit `DRAFT` proposal), **never** overwriting an existing active/accepted EDL revision silently and **never** enqueueing a render automatically.

---

## 6. Asset Selection & Verification Strategy

- **Metadata-Based Matching (M6 V1):** Match scenes to assets using verified `MediaAsset` metadata (`mediaKind`, `durationMs`, `width/height` aspect ratio, `fps`, `audioCodec`, `originalFilename`, and `VideoProjectAsset.role`/`sortOrder`) plus optional operator-supplied asset descriptions/tags.
- **Anti-Hallucination & Deduplication:** Prompt includes an explicit allowlist of `assetId`s; post-generation validator rejects any invented `assetId` and flags/penalizes duplicate consecutive video asset selections unless the catalog has fewer assets than scenes.
- **Explicit Distinction:** Metadata-based matching does **not** perform pixel-level visual understanding (e.g., detecting faces or objects inside video frames). No paid/heavy CV pipeline is introduced in M6.

---

## 7. OmniRoute Integration Assessment

- **Verified Repo Findings:**
  - `OpenAICompatibleTransport` (**ALREADY IMPLEMENTED** in `packages/shared`) supports `omniroute` via `OMNIROUTE_BASE_URL`, `OMNIROUTE_API_KEY`, `OMNIROUTE_MODEL`, `response_format: { type: 'json_object' }`, token usage, timeouts, and retries.
  - **Text-Only Capability:** `OpenAICompatibleTransport` only sends string chat messages (`content: string | null`); it does **not** support multimodal image/video frames (**MISSING**).
  - **Reuse Decision:** Reuse `createAgentLLMProvider()` / `OpenAICompatibleLLMProvider` (`packages/agent-runtime`) via a thin `IAiScenePlannerProvider` adapter (with `MockScenePlannerProvider` for deterministic CI tests), rather than duplicating HTTP transport logic.
  - **Minimal Safe Integration Required (**MISSING**):** Wire `createAgentLLMProvider()` into `createMediaRuntimeServices()` (or `AiScenePlanningService`) with `supportsJsonResponseFormat` fallback (strip markdown code fences if a free model ignores `json_object` mode) and strict `maxResponseBytes` / `timeoutMs` caps.
- **UNVERIFIED:** Live OmniRoute free-tier model adherence to complex nested `ScenePlanV1` JSON schemas cannot be verified offline without live credentials.

---

## 8. Human Approval & Editing Workflow (**PROPOSED**)

Operators retain full control via backend endpoints (no UI/JARVIS redesign in M6):
- Generate AI scene plan proposal (`POST /v1/video-projects/:projectId/ai-plan`).
- Inspect/compare scene plans and candidate EDL (`GET /v1/video-projects/:projectId/ai-plans`, `GET .../ai-plans/:planId`).
- Edit scene order, durations, asset IDs, transitions, or subtitles (`PATCH /v1/video-projects/:projectId/ai-plans/:planId` or regenerate a single scene via `POST .../scenes/:sceneId/regenerate`).
- Accept/promote a validated plan into a new `video_project_edls` revision (`POST /v1/video-projects/:projectId/ai-plans/:planId/accept`), or reject (`POST .../reject`).
- Explicit `POST /v1/video-projects/:projectId/render` remains the sole render trigger.

---

## 9. Job & Persistence Architecture (**PROPOSED**)

- **Migration 65 (**MISSING / PROPOSED**):**
  - `video_ai_planning_jobs`: durable job queue mirroring `video_editing_jobs` (`id`, `video_project_id`, `workspace_id`, `status` [`QUEUED`,`RUNNING`,`RETRY_WAIT`,`COMPLETED`,`FAILED`,`CANCELLED`], `idempotency_key`, `request_hash`, `prompt_version`, `model_id`, `provider_name`, `correlation_id`, `attempt_count`, `max_attempts`, `lease_owner`, `lease_expires_at`, `lease_epoch`, `token_usage_json`, `last_error_code`, timestamps).
  - `video_scene_plans`: immutable plan revisions (`id`, `video_project_id`, `workspace_id`, `planning_job_id`, `plan_revision`, `status` [`PROPOSED`,`ACCEPTED`,`REJECTED`,`SUPERSEDED`], `prompt_version`, `model_id`, `scene_plan_json`, `candidate_edl_json`, `plan_hash`, `accepted_edl_revision`, `created_by`, `created_at`).
- **Observability:** Record `promptVersion`, `modelId`, `correlationId`, `LLMUsageMetrics` (`promptTokens`, `completionTokens`, `totalTokens`), and append-only planning audit events.

---

## 10. API Contract Proposals (**PROPOSED**)

All endpoints under `/v1/video-projects/:projectId/...`, using `requireAuth` + `requireWorkspaceMembership`:
- `POST /ai-plans/generate` (`OPERATOR`, `Idempotency-Key`) -> `202 Accepted` (enqueues `video_ai_planning_jobs`, never runs LLM synchronously in HTTP request if async worker is used, or bounded timeout).
- `GET /ai-plans` & `GET /ai-plans/:planId` (`VIEWER`) -> lists/gets `PublicVideoScenePlanDto`.
- `PATCH /ai-plans/:planId` (`OPERATOR`) -> human edits scenes/durations/assets/subtitles; re-validates via `ScenePlanToEdlConverter` + `VideoEdlCompiler`.
- `POST /ai-plans/:planId/scenes/:sceneId/regenerate` (`OPERATOR`, `Idempotency-Key`) -> regenerates single scene while preserving other scenes.
- `POST /ai-plans/:planId/accept` (`OPERATOR`, `expectedEdlRevision`) -> converts to `VideoEdlV1` and saves as next `video_project_edls` revision.
- `POST /ai-plans/:planId/reject` (`OPERATOR`) -> marks plan `REJECTED` without touching `video_project_edls`.

---

## 11. Security & Authorization Boundaries

- Trusted `request.workspaceContext` only; ignore client-supplied `workspaceId`.
- Prompt injection defense: wrap user scripts/briefs/filenames in delimited untrusted data blocks; never let LLM output specify filesystem paths, FFmpeg flags, or unverified `assetId`s.
- Secret sanitization via `SecretSanitizer` on all LLM/OmniRoute error logs.

---

## 12. Failure Recovery & Concurrency Design

- Planning failures (`TIMEOUT`, `RATE_LIMIT`, `MALFORMED`) transition the planning job to `RETRY_WAIT` or `FAILED` without mutating `video_project_edls`.
- Lease-epoch fencing prevents stale planning workers from committing superseded plans.
- Cancellation (`POST /v1/video-ai-planning-jobs/:jobId/cancel`) aborts in-flight HTTP `AbortSignal` to OmniRoute.

---

## 13. Cost & Provider Assessment (₹0 / Free-First)

- **Verified:** `MockLLMProvider` and local `OllamaLLMProvider` cost ₹0. `OpenAICompatibleTransport` supports any free-tier OpenAI-compatible gateway (e.g., OmniRoute routing to free-tier text models).
- **Constraints:** Free-tier gateways impose strict RPM/TPM rate limits, smaller context windows, and variable JSON-mode reliability. Text-only models cannot inspect video frames; M6 relies strictly on verified M4 metadata + text scripts. Local Ollama depends on host hardware and must not be required for Render Free production.

---

## 14. Testing & Acceptance Criteria

- **M6.1:** Schema, prompt/catalog builder, and Migration 65 persistence + immutability tests.
- **M6.2:** `ScenePlanToEdlConverter`, `MockScenePlannerProvider` + `OpenAICompatibleLLMProvider` (mocked `fetchFn`) tests, invalid/hallucinated asset rejection, and M5 `VideoEdlCompiler` round-trip verification.
- **M6.3:** Durable planning worker (disabled by default), lease fencing, cancellation, token-usage logging, and Fastify API RBAC/idempotency/accept/reject tests.

---

## 15. Risks & Dependencies

- **Dependency:** Live OmniRoute/free-model JSON reliability is **UNVERIFIED** without live keys; requires strict Zod validation + fence-stripping fallback.
- **Risk:** Asset catalogs with no descriptive filenames/metadata limit semantic matching quality -> mitigate by allowing optional operator `sceneHint`/`description` metadata on project asset links in M6.

---

## 16. Sequential Implementation Milestones (**PROPOSED**)

1. **M6.1 — Schemas & Migration 65 Persistence:** `video-scene-plan.ts`, Migration 65 (`video_ai_planning_jobs`, `video_scene_plans`), repositories.
2. **M6.2 — AI Planner Service & Scene-to-EDL Converter:** `AiScenePlannerService`, `ScenePlanToEdlConverter`, `OpenAICompatible` + `Mock` adapters, M5 compiler dry-run gate.
3. **M6.3 — Planning Worker & Fastify APIs:** `AiScenePlanningWorker` (disabled by default), `/ai-plans/*` routes, accept/reject/edit/regenerate flows.
4. **M6.4 — End-to-End Verification:** Full monorepo regression + TypeScript checks.

---

## 17. Explicit Out-of-Scope Features (**DEFERRED**)

- Live Instagram publishing, automatic rendering without operator action, JARVIS UI/UX, TTS voiceover synthesis integration in multi-clip timelines, and enabling background workers by default.

---

## 18. M6.8–M6.13 Addendum (Implemented Capabilities & Boundaries)

- **M6.8 — Intelligent Video Quality Evaluation (Migration 67, `video_quality_evaluations`):** Immutable, workspace-isolated 10-dimension evaluator (`VideoQualityEvaluator`) strictly distinguishing `MEASURED`, `HEURISTIC_ESTIMATE`, `PROVIDER_INTERPRETATION`, and `UNAVAILABLE` signals without fabricating pixel/acoustic evidence or mutating EDLs.
- **M6.9 — Controlled Revision & Improvement Engine (Migration 68, `video_revision_proposals` / `video_revision_proposal_events`):** Bounded ScenePlan patch generation (`ControlledRevisionEngine`) anchored to M6.8 findings, dry-run validated via M6.6/M5 `VideoEdlCompiler`, capped per cycle (`maxAttemptsPerCycle <= 10`), and committed to approved EDLs strictly upon explicit `OPERATOR` approval.
- **M6.10 — Multimodal Scene Understanding (`MultimodalSceneUnderstandingService`):** Honest capability declaration over the text-only `OpenAICompatibleTransport`, bounded local image/frame analysis, strict metadata-only fallback distinction, and disabled-by-default provider abstraction.
- **M6.11 — Generative Video Adapter Evaluation (`ADAPTER_DECISION_MATRIX`):** Evidence-based decisions: **FFmpeg (`ADOPT`)**, **Auto-Editor (`DEFER`)**, **Wan 2.2 (`DEFER`)**, **VACE (`REJECT`)**, with provider-neutral interfaces (`IGenerativeVideoEditingAdapter`) disabled by default.
- **M6.12 — Intelligent Editing Orchestrator (Migration 69, `video_intelligent_editing_workflows` / `video_intelligent_editing_workflow_events`):** Durable, lease-fenced 10-stage workflow state machine integrated into `AiScenePlanningWorker` (`enabled = false` by default), always pausing at `AWAITING_HUMAN_REVIEW` and separating `HUMAN_APPROVED` from explicit `RENDER_AUTHORIZED`.

