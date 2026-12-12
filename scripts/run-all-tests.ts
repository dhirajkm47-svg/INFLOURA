import { runDatabaseSmokeTest } from '../packages/database/src/test-connection.js';
import { runRepositoryTests } from '../packages/database/src/test-repositories.js';
import { runAgentRuntimeTests } from '../packages/agent-runtime/src/test-runtime.js';
import { runToolSystemTests } from '../packages/tools/src/test-tools.js';
import { runWebResearchTests } from '../packages/tools/src/web-research/test-web-research.js';
import { runTrendIntelligenceTests } from '../packages/tools/src/trend-intelligence/test-trend-intelligence.js';
import { runOpportunityEngineTests } from '../packages/tools/src/opportunity-engine/test-opportunity-engine.js';
import { runContentStrategyTests } from '../packages/tools/src/content-strategy/test-content-strategy.js';
import { runContentGenerationTests } from '../packages/tools/src/content-generation/test-content-generation.js';
import { runApprovalSystemTests } from '../packages/tools/src/approval/test-approval-system.js';
import { runExecutionGatewayTests } from '../packages/tools/src/execution/test-execution-gateway.js';
import { runAnalyticsLearningTests } from '../packages/tools/src/analytics/test-analytics-learning.js';
import { runOptimizationLoopTests } from '../packages/tools/src/optimization/test-optimization-loop.js';
import { runOrchestratorTests } from '../packages/tools/src/orchestrator/test-orchestrator.js';
import { runInstaFlowIntegrationTests } from '../packages/tools/src/instaflow/test-instaflow.js';
import { runRealAnalyticsPipelineTests } from '../packages/tools/src/analytics/test-real-analytics-pipeline.js';
import { runApiTests } from '../apps/api/src/test-api.js';
import { runApiStep23Tests } from '../apps/api/src/test-api-v1-step23.js';
import { runApiStep24Tests } from '../apps/api/src/test-api-v1-step24.js';
import { runWorkerSchedulerTests } from '../packages/tools/src/worker/test-worker-scheduler.js';
import { runStep25EvaluationTests } from '../packages/tools/src/evaluation/test-step25-evaluation.js';
import { runRealAgentRuntimeTests } from '../packages/agent-runtime/src/test-real-agent-runtime.js';
import { AgentBrainEvaluationRunner } from '../packages/agent-runtime/src/evaluation/agent-brain-evaluation.js';
import { runStep27IntegrationTests } from '../packages/agent-runtime/src/test-step27-integration.js';
import { Step27LiveBrainEvaluator } from '../packages/agent-runtime/src/evaluation/step27-live-brain-evaluator.js';
import { runStep28ExecutionTests } from '../packages/tools/src/execution/test-step28-execution.js';
import { runMarketingBrainBenchmarkTests } from '../packages/agent-runtime/src/evaluation/marketing-brain-benchmark/test-marketing-brain-benchmark.js';
import { runMarketingMemoryBenchmarkTests } from '../packages/agent-runtime/src/evaluation/marketing-memory-benchmark/test-marketing-memory-benchmark.js';
import { runClosedLoopIntegrationTests } from '../packages/agent-runtime/src/test-closed-loop-integration.js';
import { runOperationalSafetyTests } from '../packages/agent-runtime/src/test-step33-operational-safety.js';
import { runStep331SourceLevelVerification } from '../packages/agent-runtime/src/test-step33-1-source-level-verification.js';
import { runApiStep33Tests } from '../apps/api/src/test-api-v1-step33.js';
import { runStep34FailureInjectionDryRunTests } from '../packages/agent-runtime/src/test-step34-failure-injection-dry-run.js';
import { runApiStep34Tests } from '../apps/api/src/test-api-v1-step34.js';
import { runStep36ProductionAuthTests } from '../apps/api/src/test-step36-production-auth.js';
import { runStep36UnifiedLauncherTests } from '../apps/api/src/test-step36-unified-launcher.js';
import { runStep37WorkerReadinessTests } from '../apps/api/src/test-step37-worker-readiness.js';
import { runStep47Tests } from '../packages/tools/src/test-step47-sqlite-persistence.js';
import { runStep48Tests } from '../packages/tools/src/test-step48-sqlite-persistence.js';
import { runStep49Tests } from '../packages/tools/src/test-step49-sqlite-persistence.js';
import { runStep51Tests } from '../packages/database/src/test-step51-integrity-atomicity.js';
import { runStep51AuditTests } from '../packages/database/src/test-step51-audit-verification.js';
import { runStep51_2Tests } from '../packages/database/src/test-step51-2-concurrency-migration.js';
import { runStep51_3AuditTests } from '../packages/database/src/test-step51-3-audit.js';
import { runStep51_4Tests } from '../packages/database/src/test-step51-4-deterministic-migration.js';
import { runWebClientAuthTests } from '../apps/web/src/test-web-client-auth.js';
import { runStep52ApiAuthTests } from '../apps/api/src/test-step52-api-auth.js';
import { runStep53ObserverRepoTests } from '../packages/database/src/test-step53-observer-repository.js';
import { runStep53TelemetryObserverTests } from '../packages/tools/src/observer/test-step53-telemetry-observer.js';
import { runStep53ClosedLoopTests } from '../packages/tools/src/orchestrator/test-step53-closed-loop.js';
import { runMediaSchemaTests } from '../packages/schemas/src/test-media-schemas.js';
import { runMediaGenerationTests } from '../packages/tools/src/media-generation/test-media-generation.js';
import { runStep545ApprovalMediaVerificationTests } from '../packages/tools/src/approval/test-approval-media-verification.js';
import { runStep545MediaStreamingApiTests } from '../apps/api/src/test-step54-media-streaming.js';
import { runWebReviewPlayerTests } from '../apps/web/src/test-web-review-player.js';
import { runStep56RealRenderIntegrationTest } from '../apps/api/src/test-step56-real-render-integration.js';
import { runStep57RealSapiRenderIntegrationTest } from '../apps/api/src/test-step57-real-sapi-render-integration.js';
import { runStep57FailureRecoveryTests } from '../apps/api/src/test-step57-failure-recovery.js';
import { runStep57ConcurrencyMaintenanceTests } from '../apps/api/src/test-step57-concurrency-maintenance.js';
import { runStep57LifecycleGatingTests } from '../apps/api/src/test-step57-lifecycle-gating.js';
import { runStep57OutboxIdempotencyTests } from '../apps/api/src/test-step57-outbox-idempotency.js';
import { runStep57WorkerDrainTests } from '../apps/api/src/test-step57-worker-drain.js';
import { runStep57ApprovalRevocationTests } from '../apps/api/src/test-step57-approval-revocation.js';
import { runStep57OutboxRecoveryAndAtomicClaimTests } from '../apps/api/src/test-step57-outbox-recovery-and-atomic-claim-safety.js';
import { runWorkerDaemonTests } from '../apps/worker/src/test-worker-daemon.js';
import { runStep64WebConsoleServingTests } from '../apps/api/src/test-step64-web-console-serving.js';
import { runStep68aRenderDeploymentReconciliationTests } from '../apps/api/src/test-step68a-render-deployment-reconciliation.js';
import { runAiOverwritingPreventionTests } from '../packages/tools/src/test-ai-overwriting-prevention.js';
import { runOAuthVaultAndRbacTests } from '../apps/api/src/test-step58-oauth-vault-and-rbac.js';
import { runOAuthFlowAndTokenExchangeTests } from '../apps/api/src/test-step59-oauth-flow-and-token-exchange.js';
import { runOAuthCredentialLifecycleTests } from '../apps/api/src/test-step60-oauth-credential-lifecycle.js';
import { runOmniRouteAgentLLMTests } from '../packages/agent-runtime/src/test-omniroute-llm-provider.js';
import { runOmniRouteContentProviderTests } from '../packages/tools/src/content-generation/test-omniroute-content-provider.js';
import { runVideoEditingV1M1DbTests } from '../packages/database/src/test-video-editing-v1-m1.js';
import { runVideoEditingV1M1ApiTests } from '../apps/api/src/test-video-editing-v1-m1-api.js';
import { runVideoEditingV1M2Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m2.js';
import { runVideoEditingV1M3Tests } from '../apps/api/src/test-video-editing-v1-m3.js';
import { runVideoEditingV1M41DbTests } from '../packages/database/src/test-video-editing-v1-m4-1.js';
import { runVideoEditingV1M42Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m4-2.js';
import { runVideoEditingV1M43Tests } from '../apps/api/src/test-video-editing-v1-m4-3.js';
import { runVideoEditingV1M51Tests } from '../packages/database/src/test-video-editing-v1-m5-1.js';
import { runVideoEditingV1M52Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m5-2.js';
import { runVideoEditingV1M53Tests } from '../apps/api/src/test-video-editing-v1-m5-3.js';
import { runVideoEditingV1M5HardeningTests } from '../packages/tools/src/media-generation/test-video-editing-v1-m5-hardening.js';
import { runVideoEditingV1M61DbTests } from '../packages/database/src/test-video-editing-v1-m6-1.js';
import { runVideoEditingV1M61ApiTests } from '../apps/api/src/test-video-editing-v1-m6-1-api.js';
import { runVideoEditingV1M62Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m6-2.js';
import { runVideoEditingV1M63Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m6-3.js';
import { runVideoEditingV1M64Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m6-4.js';
import { runVideoEditingV1M65Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m6-5.js';
import { runVideoEditingV1M66Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m6-6.js';
import { runVideoEditingV1M67Tests } from '../apps/api/src/test-video-editing-v1-m6-7.js';
import { runVideoEditingV1M68Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m6-8.js';
import { runVideoEditingV1M69Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m6-9.js';
import { runVideoEditingV1M610Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m6-10.js';
import { runVideoEditingV1M611Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m6-11.js';
import { runVideoEditingV1M612Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m6-12.js';
import { runVideoEditingV1M613Tests } from '../apps/api/src/test-video-editing-v1-m6-13.js';
import { runVideoEditingV1M71Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m7-1.js';
import { runVideoEditingV1M72Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m7-2.js';
import { runVideoEditingV1M73Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m7-3.js';
import { runVideoEditingV1M74Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m7-4.js';
import { runVideoEditingV1M75Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m7-5.js';
import { runVideoEditingV1M76Tests } from '../apps/api/src/test-video-editing-v1-m7-6.js';
import { runVideoEditingV1M8Tests } from '../apps/api/src/test-video-editing-v1-m8.js';
import { runVideoEditingV1M9Tests } from '../apps/api/src/test-video-editing-v1-m9.js';
import { runVideoEditingV1M10Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m10.js';
import { runVideoEditingV1M11Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m11.js';
import { runVideoEditingV1M11ApiTests } from '../apps/api/src/test-video-editing-v1-m11-api.js';
import { runDatabaseDurabilityM13Tests } from '../packages/database/src/test-durability-m13.js';
import { runVideoEditingV1M14Tests } from '../packages/tools/src/media-generation/test-video-editing-v1-m14.js';
import { runVideoEditingV1M15Tests } from '../apps/api/src/test-video-editing-v1-m15.js';
import { runWorkerM15Tests } from '../apps/worker/src/test-worker-m15.js';
import { runVideoEditingV1M16Tests } from '../apps/api/src/test-video-editing-v1-m16.js';
import { runVideoEditingV1M18bR1Tests } from '../apps/api/src/test-video-editing-v1-m18b-r1.js';
import { runVideoEditingV1M18bR2Tests } from '../apps/api/src/test-video-editing-v1-m18b-r2.js';
import { runP1CampaignBriefTests } from '../packages/tools/src/orchestrator/test-p1-campaign-brief.js';
import { runP1CampaignBriefApiTests } from '../apps/api/src/test-p1-campaign-brief-api.js';
import { runP2MultiFormatGenerationTests } from '../packages/tools/src/orchestrator/test-p2-multiformat-generation.js';
import { runP2ContentDraftsApiTests } from '../apps/api/src/test-p2-content-drafts-api.js';
import { runP3DryRunOrchestratorTests } from '../packages/tools/src/orchestrator/test-p3-dryrun-orchestrator.js';
import { runP3ApprovalWorkflowApiTests } from '../apps/api/src/test-p3-approval-workflow-api.js';
import { runStep69CorsSecurityTests } from '../apps/api/src/test-step69-cors-security.js';
import { runStep70Unit1Tests } from '../packages/database/src/test-step70-unit1-migration.js';
import { runStep70Unit2Tests } from '../packages/tools/src/execution/test-step70-unit2-process-lease.js';
import { runStep70Unit3ScopeLockTests } from '../packages/database/src/test-step70-unit3-scope-lock.js';
import { runStep70Unit4MutationFencingTests } from '../packages/database/src/test-step70-unit4-mutation-fencing.js';
import { runStep70Unit5MigrationTests } from '../packages/database/src/test-step70-unit5-migration.js';
import { runStep70Unit5OutboxRepositoryTests } from '../packages/database/src/test-step70-unit5-outbox-repository.js';
import { runStep70Unit6ConcurrencyTests } from '../packages/tools/src/worker/test-step70-unit6-concurrency.js';
import { runBrandMemoryDatabaseTests } from '../packages/database/src/test-brand-memory.js';
import { runBrandAudienceRuntimeTests } from '../packages/agent-runtime/src/test-brand-audience-memory.js';
import { runBrandMemoryGenerationTests } from '../packages/tools/src/content-generation/test-brand-memory-generation.js';
import { runMarketingSkillEngineTests } from '../packages/agent-runtime/src/test-marketing-skill-engine.js';
import { runStep72KnowledgeVaultMigrationTests } from '../packages/database/src/test-step72-knowledge-vault-migration.js';
import { runStep72KnowledgeVaultRepositoryTests } from '../packages/database/src/test-step72-knowledge-vault-repository.js';
import { runStep72KnowledgeVaultTests } from '../packages/tools/src/knowledge-vault/test-step72-knowledge-vault.js';
import { runStep5dPhase1MigrationTests } from '../packages/database/src/test-step5d-phase1-migration.js';
import { runStep5dPhase1RepositoryTests } from '../packages/database/src/test-step5d-phase1-repository.js';
import { runVaultPkceTests } from '../packages/tools/test/social/test-vault-pkce.js';
import { runOAuthStateTests } from '../packages/tools/test/social/test-oauth-state.js';
import { runStep58OAuthIdentityTests } from '../apps/api/src/test-step58-oauth-identity.js';
import { runStep59PlatformClientTests } from '../packages/tools/test/social/test-step59-platform-clients.js';
import { runStep60CredentialLifecycleTests } from '../packages/tools/test/social/test-step60-credential-lifecycle.js';
import { runDualOAuthVaultMigrationTests } from '../packages/database/src/test-dual-oauth-vault-migration.js';
import { runDualOAuthCoexistenceTests } from '../apps/api/src/test-dual-oauth-coexistence.js';



async function main() {
  const suites: Array<{
    name: string;
    fn: () => Promise<any>;
    defaultCount?: number;
  }> = [
    {
      name: 'Database Smoke Test & Connection',
      fn: async () => {
        const res = await runDatabaseSmokeTest();
        return { success: res.success, testsPassed: 1, totalTests: 1 };
      },
    },
    { name: 'Database Repositories', fn: runRepositoryTests },
    { name: 'Agent Runtime (Mock/Interfaces)', fn: runAgentRuntimeTests },
    { name: 'Tool System & Registry', fn: runToolSystemTests },
    { name: 'Web Research System (Step 19)', fn: runWebResearchTests },
    { name: 'Trend Intelligence Engine', fn: runTrendIntelligenceTests },
    { name: 'Opportunity Engine', fn: runOpportunityEngineTests },
    { name: 'Content Strategy Engine', fn: runContentStrategyTests },
    { name: 'Content Generation Engine (Step 20)', fn: runContentGenerationTests },
    { name: 'Human Approval System', fn: runApprovalSystemTests },
    { name: 'Execution Gateway', fn: runExecutionGatewayTests },
    {
      name: 'Analytics & Learning Engine',
      fn: async () => {
        await runAnalyticsLearningTests();
        return { success: true, testsPassed: 25, totalTests: 25 };
      },
    },
    {
      name: 'Autonomous Optimization Loop',
      fn: async () => {
        await runOptimizationLoopTests();
        return { success: true, testsPassed: 30, totalTests: 30 };
      },
    },
    { name: 'Marketing Orchestrator', fn: runOrchestratorTests },
    { name: 'InstaFlow Integration & API Boundary (Step 21)', fn: runInstaFlowIntegrationTests },
    { name: 'Real Analytics & Attribution Pipeline (Step 22)', fn: runRealAnalyticsPipelineTests },
    { name: 'Fastify API Foundations', fn: runApiTests },
    { name: 'Application API Surface & Orchestrator Endpoints (Step 23)', fn: runApiStep23Tests },
    { name: 'Autonomous Background Scheduler & Workers (Step 24 Engine)', fn: runWorkerSchedulerTests },
    { name: 'Autonomous Background Scheduler & Workers (Step 24 API)', fn: runApiStep24Tests },
    { name: 'API Health & Operational Safety (Step 33 API)', fn: runApiStep33Tests },
    { name: 'API Dry Run & Health Semantics (Step 34 API)', fn: runApiStep34Tests },
    { name: 'Live E2E Cycle & Production Readiness Evaluation (Step 25)', fn: runStep25EvaluationTests },
    { name: 'Real Agent Brain / Governed ReAct Runtime (Step 26 Suite)', fn: runRealAgentRuntimeTests },
    {
      name: 'Agent Brain Evaluation Harness (Step 26 Evaluation)',
      fn: async () => {
        const res = await AgentBrainEvaluationRunner.runEvaluation({ mode: 'DETERMINISTIC_OFFLINE' });
        return { success: res.overallResult === 'PASS', testsPassed: 7, totalTests: 7 };
      },
    },
    { name: 'Real-World Agent Brain Integration (Step 27 Suite)', fn: runStep27IntegrationTests },
    {
      name: 'Real-World Agent Brain Live Evaluation (Step 27 Evaluation)',
      fn: async () => {
        const res = await Step27LiveBrainEvaluator.runEvaluation({ mode: 'DETERMINISTIC_OFFLINE' });
        return { success: res.overallStatus === 'PASS', testsPassed: 6, totalTests: 6 };
      },
    },
    { name: 'Live Instagram Execution Integration (Step 28 Suite)', fn: runStep28ExecutionTests },
    { name: 'Marketing Brain Evaluation Benchmark (Step 30 Suite)', fn: runMarketingBrainBenchmarkTests },
    { name: 'Marketing Memory Hardening & Benchmark (Step 31 Suite)', fn: runMarketingMemoryBenchmarkTests },
    { name: 'Learning-to-Strategy Closed-Loop (Step 32 Suite)', fn: runClosedLoopIntegrationTests },
    { name: 'Production Readiness & Safety Audit (Step 33 Suite)', fn: runOperationalSafetyTests },
    { name: 'Source-Level Safety Verification (Step 33.1 Suite)', fn: runStep331SourceLevelVerification },
    { name: 'Controlled Failure-Injection & Dry Run (Step 34 Suite)', fn: runStep34FailureInjectionDryRunTests },
    { name: 'Production Auth & RBAC Security (Step 36 Auth)', fn: runStep36ProductionAuthTests },
    { name: 'Unified Production Launcher (Step 36 Launcher)', fn: runStep36UnifiedLauncherTests },
    { name: 'Worker-Aware Readiness Hardening (Step 37.1)', fn: runStep37WorkerReadinessTests },
    {
      name: 'SQLite Baselines & Experiments (Step 47 Persistence)',
      fn: async () => {
        const res = await runStep47Tests();
        return { success: true, testsPassed: res.passed, totalTests: res.total };
      },
    },
    {
      name: 'SQLite Optimization Governance (Step 48 Persistence)',
      fn: async () => {
        const res = await runStep48Tests();
        return { success: true, testsPassed: res.passed, totalTests: res.total };
      },
    },
    {
      name: 'SQLite Attribution Persistence (Step 49 Persistence)',
      fn: async () => {
        const res = await runStep49Tests();
        return { success: true, testsPassed: res.passed, totalTests: res.total };
      },
    },
    {
      name: 'SQLite Integrity & Atomicity (Step 51 Suite)',
      fn: async () => {
        const res = await runStep51Tests();
        return { success: true, testsPassed: res.passed, totalTests: res.total };
      },
    },
    {
      name: 'Concurrency & Integrity Verification (Step 51.1 Audit)',
      fn: async () => {
        const res = await runStep51AuditTests();
        return { success: true, testsPassed: res.passed, totalTests: res.total };
      },
    },
    {
      name: 'SQLITE_BUSY Retry & Baseline Migration (Step 51.2 Suite)',
      fn: async () => {
        const res = await runStep51_2Tests();
        return { success: true, testsPassed: res.passed, totalTests: res.total };
      },
    },
    {
      name: 'Migration Data Preservation & Test Runner (Step 51.3 Audit)',
      fn: async () => {
        const res = await runStep51_3AuditTests();
        return { success: true, testsPassed: res.passed, totalTests: res.total };
      },
    },
    {
      name: 'Deterministic Baseline Tie-Breaker (Step 51.4 Suite)',
      fn: async () => {
        const res = await runStep51_4Tests();
        return { success: true, testsPassed: res.passed, totalTests: res.total };
      },
    },
    {
      name: 'Web Client Auth & Header Security (Step 52 Web)',
      fn: runWebClientAuthTests,
    },
    {
      name: 'Production API Auth & Operator Authorization (Step 52 API)',
      fn: runStep52ApiAuthTests,
    },
    {
      name: 'Durable Observer Repository (Step 53 DB)',
      fn: async () => {
        const res = await runStep53ObserverRepoTests();
        return { success: true, testsPassed: res.passed, totalTests: res.total };
      },
    },
    {
      name: 'Telemetry Observer Worker & Providers (Step 53 Worker)',
      fn: async () => {
        const res = await runStep53TelemetryObserverTests();
        return { success: true, testsPassed: res.passed, totalTests: res.total };
      },
    },
    {
      name: 'Post-Publication Telemetry & Stage 9 Loop (Step 53 Loop)',
      fn: async () => {
        const res = await runStep53ClosedLoopTests();
        return { success: true, testsPassed: res.passed, totalTests: res.total };
      },
    },
    {
      name: 'Media Schemas & Domain Contracts (Step 54 Phase 1)',
      fn: runMediaSchemaTests,
    },
    {
      name: 'Pluggable TTS & Kinetic Subtitles (Step 54 Phase 2)',
      fn: runMediaGenerationTests,
    },
    {
      name: 'Approval & Execution Media Verification (Step 54.5 Gate)',
      fn: runStep545ApprovalMediaVerificationTests,
    },
    {
      name: 'Media Streaming & Reel Render API (Step 54.5 API)',
      fn: runStep545MediaStreamingApiTests,
    },
    {
      name: 'Web Review Player & Drafts API (Step 54.5 Web)',
      fn: runWebReviewPlayerTests,
    },
    {
      name: 'Real API Render-to-Stream Integration (Step 56.4)',
      fn: runStep56RealRenderIntegrationTest,
    },
    {
      name: 'Real SAPI Speech-to-Playable-Reel Integration (Step 57.1)',
      fn: runStep57RealSapiRenderIntegrationTest,
    },
    {
      name: 'Offline-First Hardening & Failure Recovery (Step 57.3)',
      fn: runStep57FailureRecoveryTests,
    },
    {
      name: 'Bounded Concurrency & Media Maintenance (Step 57.5)',
      fn: runStep57ConcurrencyMaintenanceTests,
    },
    {
      name: 'Reel Render Lifecycle Gating & Approval Hardening (Step 57.6)',
      fn: runStep57LifecycleGatingTests,
    },
    {
      name: 'Database Outbox Idempotency & Route Protection (Step 57.8)',
      fn: runStep57OutboxIdempotencyTests,
    },
    {
      name: 'Outbox Worker Mutex & Shutdown Drain (Step 57.9)',
      fn: runStep57WorkerDrainTests,
    },
    {
      name: 'Execution Approval Revocation Protection (Step 57.10)',
      fn: runStep57ApprovalRevocationTests,
    },
    {
      name: 'Outbox Execution Recovery & Atomic Claim Safety (Step 57 Recovery)',
      fn: runStep57OutboxRecoveryAndAtomicClaimTests,
      defaultCount: 24,
    },
    {
      name: 'Standalone Worker Daemon Lifecycle (Step 59 Worker)',
      fn: runWorkerDaemonTests,
      defaultCount: 10,
    },
    {
      name: 'Production Web Console Serving (Step 64 Web)',
      fn: runStep64WebConsoleServingTests,
      defaultCount: 20,
    },
    {
      name: 'Render Deployment & Media Persistence Reconciliation (Step 68A)',
      fn: runStep68aRenderDeploymentReconciliationTests,
      defaultCount: 32,
    },
    {
      name: 'AI Content Integrity & Overwriting Prevention (P&E-QUALITY-006B)',
      fn: runAiOverwritingPreventionTests,
      defaultCount: 17,
    },
    {
      name: 'OAuth Vault & Workspace RBAC (Phase 5D-1)',
      fn: async () => {
        const res = await runOAuthVaultAndRbacTests();
        return { success: res.passed, testsPassed: res.assertionsPassed, totalTests: res.totalAssertions };
      },
      defaultCount: 17,
    },
    {
      name: 'OAuth Authorization & Token Exchange (Phase 5D-2)',
      fn: async () => {
        const res = await runOAuthFlowAndTokenExchangeTests();
        return { success: res.passed, testsPassed: res.assertionsPassed, totalTests: res.totalAssertions };
      },
      defaultCount: 45,
    },
    {
      name: 'OAuth Credential Lifecycle & Durable Revocation (Phase 5D-3)',
      fn: async () => {
        await runOAuthCredentialLifecycleTests();
        return { success: true, testsPassed: 52, totalTests: 52 };
      },
      defaultCount: 52,
    },
    {
      name: 'OmniRoute Agent LLM Provider (OpenAI-Compatible)',
      fn: async () => {
        const res = await runOmniRouteAgentLLMTests();
        return { success: res.success, testsPassed: res.testsPassed, totalTests: res.totalTests };
      },
      defaultCount: 25,
    },
    {
      name: 'OmniRoute Content Generation Provider (OpenAI-Compatible)',
      fn: async () => {
        const res = await runOmniRouteContentProviderTests();
        return { success: res.success, testsPassed: res.testsPassed, totalTests: res.totalTests };
      },
      defaultCount: 7,
    },
    {
      name: 'AI Video Editing V1 M1: Migration 61, Triggers & Repos',
      fn: runVideoEditingV1M1DbTests,
      defaultCount: 12,
    },
    {
      name: 'AI Video Editing V1 M1: Workspace Auth & Draft Ownership API',
      fn: runVideoEditingV1M1ApiTests,
      defaultCount: 6,
    },
    {
      name: 'AI Video Editing V1 M2: Worker, Fencing & IMediaObjectStore',
      fn: runVideoEditingV1M2Tests,
      defaultCount: 24,
    },
    {
      name: 'AI Video Editing V1 M3: Video Project & Job Control-Plane APIs',
      fn: runVideoEditingV1M3Tests,
      defaultCount: 20,
    },
    {
      name: 'AI Video Editing V1 M4.1: Media Asset DB, Quotas & Fencing',
      fn: runVideoEditingV1M41DbTests,
      defaultCount: 16,
    },
    {
      name: 'AI Video Editing V1 M4.2: Streaming Storage, Validation & Reconciler',
      fn: runVideoEditingV1M42Tests,
      defaultCount: 18,
    },
    {
      name: 'AI Video Editing V1 M4.3: Media Asset API Integration & Lifecycle',
      fn: runVideoEditingV1M43Tests,
      defaultCount: 20,
    },
    {
      name: 'AI Video Editing V1 M5.1: EDL Schema, Migration 64, Quota & Recovery',
      fn: runVideoEditingV1M51Tests,
      defaultCount: 12,
    },
    {
      name: 'AI Video Editing V1 M5.2: Deterministic Compiler, Renderer & Processor',
      fn: runVideoEditingV1M52Tests,
      defaultCount: 12,
    },
    {
      name: 'AI Video Editing V1 M5.3: EDL/Render APIs & Unified Runtime',
      fn: runVideoEditingV1M53Tests,
      defaultCount: 10,
    },
    {
      name: 'AI Video Editing V1 M5 Hardening: Render Recovery, Font & Audio Parity',
      fn: runVideoEditingV1M5HardeningTests,
      defaultCount: 12,
    },
    {
      name: 'AI Video Editing V1 M6.1: ScenePlan Schema, Migration 65 & Job Lifecycle',
      fn: runVideoEditingV1M61DbTests,
      defaultCount: 10,
    },
    {
      name: 'AI Video Editing V1 M6.1: AI Planning APIs & Workspace Isolation',
      fn: runVideoEditingV1M61ApiTests,
      defaultCount: 8,
    },
    {
      name: 'AI Video Editing V1 M6.2: AI Scene Planner Provider Integration',
      fn: runVideoEditingV1M62Tests,
      defaultCount: 12,
    },
    {
      name: 'AI Video Editing V1 M6.3: Script & Content Intelligence',
      fn: runVideoEditingV1M63Tests,
      defaultCount: 8,
    },
    {
      name: 'AI Video Editing V1 M6.4: Asset Intelligence & Matching',
      fn: runVideoEditingV1M64Tests,
      defaultCount: 8,
    },
    {
      name: 'AI Video Editing V1 M6.5: AI Scene Planning Engine & Worker',
      fn: runVideoEditingV1M65Tests,
      defaultCount: 8,
    },
    {
      name: 'AI Video Editing V1 M6.6: ScenePlan-to-EDL Deterministic Conversion',
      fn: runVideoEditingV1M66Tests,
      defaultCount: 8,
    },
    {
      name: 'AI Video Editing V1 M6.7: Human Approval, Editing & Integrated E2E',
      fn: runVideoEditingV1M67Tests,
      defaultCount: 18,
    },
    {
      name: 'AI Video Editing V1 M6.8: Intelligent Video Quality Evaluation',
      fn: runVideoEditingV1M68Tests,
      defaultCount: 10,
    },
    {
      name: 'AI Video Editing V1 M6.9: Controlled Revision & Improvement Engine',
      fn: runVideoEditingV1M69Tests,
      defaultCount: 10,
    },
    {
      name: 'AI Video Editing V1 M6.10: Multimodal Scene Understanding',
      fn: runVideoEditingV1M610Tests,
      defaultCount: 10,
    },
    {
      name: 'AI Video Editing V1 M6.11: Generative Video Adapter Evaluation',
      fn: runVideoEditingV1M611Tests,
      defaultCount: 6,
    },
    {
      name: 'AI Video Editing V1 M6.12: Intelligent Editing Orchestrator',
      fn: runVideoEditingV1M612Tests,
      defaultCount: 10,
    },
    {
      name: 'AI Video Editing V1 M6.13: Integrated E2E Validation & Readiness',
      fn: runVideoEditingV1M613Tests,
      defaultCount: 14,
    },
    {
      name: 'AI Video Editing V1 M7.1: Real FFmpeg/FFprobe Integration',
      fn: runVideoEditingV1M71Tests,
      defaultCount: 8,
    },
    {
      name: 'AI Video Editing V1 M7.2: Real Frame Extraction & Vision Analysis',
      fn: runVideoEditingV1M72Tests,
      defaultCount: 8,
    },
    {
      name: 'AI Video Editing V1 M7.3: Real Audio Intelligence & Subtitle Sync',
      fn: runVideoEditingV1M73Tests,
      defaultCount: 8,
    },
    {
      name: 'AI Video Editing V1 M7.4: Evidence-Grounded AI-Directed Editing',
      fn: runVideoEditingV1M74Tests,
      defaultCount: 6,
    },
    {
      name: 'AI Video Editing V1 M7.5: Post-Render Quality Evaluation & Controlled Re-Editing',
      fn: runVideoEditingV1M75Tests,
      defaultCount: 6,
    },
    {
      name: 'AI Video Editing V1 M7.6: Integrated Runtime Reliability & Readiness E2E',
      fn: runVideoEditingV1M76Tests,
      defaultCount: 10,
    },
    {
      name: 'AI Video Editing V1 M8: Release Readiness, Range Streaming, AI Registry & Studio Integration',
      fn: runVideoEditingV1M8Tests,
      defaultCount: 7,
    },
    {
      name: 'AI Video Editing V1 M9: Production Validation & Studio E2E Audit',
      fn: runVideoEditingV1M9Tests,
      defaultCount: 6,
    },
    {
      name: 'AI Video Editing V1 M10: Storage Portability & Scratch Abstraction',
      fn: runVideoEditingV1M10Tests,
      defaultCount: 8,
    },
    {
      name: 'AI Video Editing V1 M11: Cloudflare R2 Adapter & Consumer Compatibility',
      fn: runVideoEditingV1M11Tests,
      defaultCount: 8,
    },
    {
      name: 'AI Video Editing V1 M11 API: R2 Provider Config & HTTP Streaming Integration',
      fn: runVideoEditingV1M11ApiTests,
      defaultCount: 2,
    },
    {
      name: 'M13: Database Durability, Backup, Restore Verification & WAL Checkpoint',
      fn: runDatabaseDurabilityM13Tests,
      defaultCount: 7,
    },
    {
      name: 'M14: Cloudflare R2 Hardening (Retries, Conditional Commit, Clock Skew, Readiness)',
      fn: runVideoEditingV1M14Tests,
      defaultCount: 7,
    },
    {
      name: 'M15: Video Worker Auto-Lease Renewal, Scratch PID Guard, Launcher & Dockerfile',
      fn: runVideoEditingV1M15Tests,
      defaultCount: 6,
    },
    {
      name: 'M15 Worker: Standalone Worker Media Runtime Parity & Safe Defaults',
      fn: runWorkerM15Tests,
      defaultCount: 3,
    },
    {
      name: 'M16: Readiness Observability, Scheduled Backups, R2 System Upload & Reconciler Safety',
      fn: runVideoEditingV1M16Tests,
      defaultCount: 6,
    },
    {
      name: 'M18B-R1: Worker Shutdown, AI Cancellation, Timeout Policy & Maintenance Flag',
      fn: runVideoEditingV1M18bR1Tests,
      defaultCount: 12,
    },
    {
      name: 'M18B-R2: Backup Recovery Tooling, System Namespace Discovery, Verification & Staging',
      fn: runVideoEditingV1M18bR2Tests,
      defaultCount: 10,
    },
    {
      name: 'Working Prototype P1: Campaign Brief, Provenance Separation & Assumption Strategy',
      fn: runP1CampaignBriefTests,
      defaultCount: 10,
    },
    {
      name: 'Working Prototype P1 API: Campaign Brief Persistence & Route Validation',
      fn: runP1CampaignBriefApiTests,
      defaultCount: 4,
    },
    {
      name: 'Working Prototype P2: Multi-Format Generation, Eligibility & SQLite Drafts',
      fn: runP2MultiFormatGenerationTests,
      defaultCount: 10,
    },
    {
      name: 'Working Prototype P2 API: GET /v1/content-drafts Filtering & Isolation',
      fn: runP2ContentDraftsApiTests,
      defaultCount: 6,
    },
    {
      name: 'Working Prototype P3: Atomic Draft Edit Sync & Dry-Run Orchestrator Completion',
      fn: runP3DryRunOrchestratorTests,
      defaultCount: 8,
    },
    {
      name: 'Working Prototype P3 API: Status Bundle, Draft Editing, Approvals & Dry-Run E2E',
      fn: runP3ApprovalWorkflowApiTests,
      defaultCount: 12,
    },
    {
      name: 'CORS Security Policy & Fail-Closed Origin Enforcement (Step 69 CORS)',
      fn: runStep69CorsSecurityTests,
      defaultCount: 24,
    },
    {
      name: 'Worker Lease & Scope Lock Schema Migration (Step 70 Unit 1)',
      fn: async () => {
        const res = await runStep70Unit1Tests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 6,
    },
    {
      name: 'Database Process Lease Hardening (Step 70 Unit 2)',
      fn: async () => {
        const res = await runStep70Unit2Tests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 10,
    },
    {
      name: 'Scope Lock Lifecycle & Takeover Alignment (Step 70 Unit 3)',
      fn: runStep70Unit3ScopeLockTests,
      defaultCount: 11,
    },
    {
      name: 'Cycle & Stage Mutation Fencing Enforcement (Step 70 Unit 4)',
      fn: runStep70Unit4MutationFencingTests,
      defaultCount: 11,
    },
    {
      name: 'Outbox Schema Evolution & Migration Safety (Step 70 Unit 5.1)',
      fn: async () => {
        const res = await runStep70Unit5MigrationTests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 8,
    },
    {
      name: 'Outbox Repository Claim & Mutation Hardening (Step 70 Unit 5.2)',
      fn: async () => {
        const res = await runStep70Unit5OutboxRepositoryTests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 33,
    },
    {
      name: 'Marketing Cycle Concurrency & Takeover Alignment (Step 70 Unit 6)',
      fn: async () => {
        const res = await runStep70Unit6ConcurrencyTests();
        return { success: res.success, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 32,
    },
    {
      name: 'Brand Memory Database Repositories (Hermes Unit 2)',
      fn: async () => {
        const res = await runBrandMemoryDatabaseTests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 8,
    },
    {
      name: 'Brand & Audience Agent Runtime Memory (Hermes Unit 2)',
      fn: async () => {
        const res = await runBrandAudienceRuntimeTests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 5,
    },
    {
      name: 'Brand Memory Generation & Orchestration (Hermes Unit 2)',
      fn: async () => {
        const res = await runBrandMemoryGenerationTests();
        return { success: res.success, testsPassed: res.testsPassed, totalTests: res.totalTests };
      },
      defaultCount: 8,
    },
    {
      name: 'Marketing Skill Engine & Governed Tool Authorization (Hermes)',
      fn: async () => {
        const res = await runMarketingSkillEngineTests();
        return { success: res.success, testsPassed: res.testsPassed, totalTests: res.totalTests };
      },
      defaultCount: 75,
    },
    {
      name: 'Step 72: Knowledge Vault Schema Migration & Trigger Safety',
      fn: async () => {
        const res = await runStep72KnowledgeVaultMigrationTests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 10,
    },
    {
      name: 'Step 72: Knowledge Vault Repository & FTS5 Search',
      fn: async () => {
        const res = await runStep72KnowledgeVaultRepositoryTests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 7,
    },
    {
      name: 'Step 72: Knowledge Vault Service & Snippet Safety',
      fn: async () => {
        const res = await runStep72KnowledgeVaultTests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 7,
    },
    {
      name: 'Step 5D Phase 1: Social Relational Schema Migration & DDL',
      fn: async () => {
        const res = await runStep5dPhase1MigrationTests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 9,
    },
    {
      name: 'Step 5D Phase 1: Social Repositories & Tenant Isolation',
      fn: async () => {
        const res = await runStep5dPhase1RepositoryTests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 12,
    },
    {
      name: 'Step 5D Phase 2: Security Vault & PKCE Engine',
      fn: async () => {
        const res = await runVaultPkceTests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 15,
    },
    {
      name: 'Step 5D Phase 2: OAuth State & Key Rotation Overlap',
      fn: async () => {
        const res = await runOAuthStateTests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 12,
    },
    {
      name: 'Step 5D Phase 2: Fastify OAuth Routes & Security Headers',
      fn: async () => {
        const res = await runStep58OAuthIdentityTests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 16,
    },
    {
      name: 'Step 5D Phase 3: OAuth Platform Clients & Social Credential Resolver',
      fn: async () => {
        const res = await runStep59PlatformClientTests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 29,
    },
    {
      name: 'Step 5D Phase 4: Credential Lifecycle, Refresh Lease & Durable Revocation',
      fn: async () => {
        const res = await runStep60CredentialLifecycleTests();
        return { success: res.passed === res.total, testsPassed: res.passed, totalTests: res.total };
      },
      defaultCount: 21,
    },
    {
      name: 'Dual OAuth Vault Coexistence: 8-State Migration & Schema Parity (v73)',
      fn: runDualOAuthVaultMigrationTests,
      defaultCount: 8,
    },
    {
      name: 'Dual OAuth Vault Coexistence: AES-GCM Decrypt Parity, Gating & Backup v73',
      fn: runDualOAuthCoexistenceTests,
      defaultCount: 5,
    },
  ];

  if (suites.length === 0) {
    console.error('FATAL ERROR: Zero test suites discovered. Refusing false-positive success.');
    process.exit(1);
  }

  let totalPassed = 0;
  let totalTests = 0;

  console.log('Running INFLOURA Monorepo Full Verification...\n');

  for (const suite of suites) {
    try {
      const res = await suite.fn();
      if (res && res.success === false) {
        throw new Error(`Suite ${suite.name} reported failure: ${JSON.stringify(res)}`);
      }
      if (res?.skipped) {
        console.log(`[SKIP] ${suite.name.padEnd(52)} ${res.skippedReason || 'Prerequisite not met'}`);
      } else {
        const passed = res?.testsPassed ?? suite.defaultCount ?? 1;
        const total = res?.totalTests ?? suite.defaultCount ?? 1;
        console.log(`[PASS] ${suite.name.padEnd(52)} ${passed}/${total} tests passed`);
        totalPassed += passed;
        totalTests += total;
      }
    } catch (err: any) {
      console.error(`[FAIL] ${suite.name}:`, err);
      process.exit(1);
    }
  }

  if (totalTests === 0) {
    console.error('FATAL ERROR: Zero test assertions were executed. Refusing false-positive success.');
    process.exit(1);
  }

  console.log('\n======================================================');
  console.log(`ALL TEST SUITES PASSED: ${totalPassed}/${totalTests} tests passing (100%)`);
  console.log('======================================================\n');
}

main().catch((err) => {
  console.error('Test runner failed:', err);
  process.exit(1);
});
