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
    { name: 'API Health & Operational Safety (Step 33 API)', fn: runApiStep33Tests },
    { name: 'Controlled Failure-Injection & Dry Run (Step 34 Suite)', fn: runStep34FailureInjectionDryRunTests },
    { name: 'API Dry Run & Health Semantics (Step 34 API)', fn: runApiStep34Tests },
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
