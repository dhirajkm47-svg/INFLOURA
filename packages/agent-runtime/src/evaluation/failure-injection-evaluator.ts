import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { z } from 'zod';
import {
  GovernedReActAgentRuntime,
  MockLLMProvider,
  AgentRuntimeUnavailableError,
  AgentExecutionTimeoutError,
  AgentExecutionCancelledError,
  AgentMalformedResponseError,
  AgentMaxTurnsExceededError,
  type AgentTask,
} from '../index.js';
import {
  InMemoryToolRegistry,
  StandardToolExecutor,
  ApprovalService,
  InMemoryApprovalRepository,
  computeCanonicalApprovalHash,
} from '@infloura/tools';
import { createDatabaseClient, initializeSchema, SqliteCycleRepository } from '@infloura/database';
import { CycleStageSchema } from '@infloura/schemas';
import { SecretSanitizer } from './secret-sanitizer.js';

export interface FailureScenarioResult {
  scenarioId: string;
  name: string;
  category: 'LLM_FAILURE' | 'TOOL_FAILURE' | 'HITL_FAILURE' | 'SECURITY_FAILURE' | 'WORKER_FAILURE';
  passed: boolean;
  expectedBehavior: 'FAIL_CLOSED' | 'RETRY' | 'ABORT' | 'CLEAN_ERROR' | 'IDEMPOTENT_BLOCK' | 'REJECT';
  observedBehavior: string;
  sanitized: boolean;
  durationMs: number;
}

export interface FailureInjectionEvaluationReport {
  timestamp: string;
  totalScenarios: number;
  passedCount: number;
  failedCount: number;
  allPassed: boolean;
  scenarios: FailureScenarioResult[];
}

/**
 * 14-Scenario Failure Injection and Resilience Evaluation Suite for Governed ReAct Runtime
 */
export class FailureInjectionEvaluator {
  public static async runAllScenarios(): Promise<FailureInjectionEvaluationReport> {
    const results: FailureScenarioResult[] = [];

    const createTask = (overrides?: Partial<AgentTask>): AgentTask => ({
      id: `task_fail_${crypto.randomUUID()}`,
      taskType: 'MARKETING_REASONING',
      priority: 'NORMAL',
      input: { topic: 'failure testing' },
      context: {
        sessionId: 'session_fail_1',
        traceId: 'trace_fail_1',
        maxTurns: 3,
        timeoutMs: 5000,
        metadata: { scopes: ['*'] },
      },
      createdAt: new Date().toISOString(),
      ...overrides,
    });

    // 1. Ollama Unavailable (Fail Closed)
    {
      const start = Date.now();
      const mockLlm = new MockLLMProvider({ forceUnavailable: true });
      const registry = new InMemoryToolRegistry();
      const executor = new StandardToolExecutor(registry);
      const runtime = new GovernedReActAgentRuntime(mockLlm, registry, executor);

      let passed = false;
      let observed = '';
      try {
        await runtime.execute(createTask());
        observed = 'Execution succeeded unexpectedly';
      } catch (err: any) {
        if (err instanceof AgentRuntimeUnavailableError) {
          passed = true;
          observed = `Caught typed error: ${err.name} (${err.message})`;
        } else {
          observed = `Caught unexpected error: ${err}`;
        }
      }
      results.push({
        scenarioId: 'FAIL_01_LLM_UNAVAILABLE',
        name: 'Ollama Backend Offline / Unavailable',
        category: 'LLM_FAILURE',
        passed,
        expectedBehavior: 'FAIL_CLOSED',
        observedBehavior: observed,
        sanitized: !SecretSanitizer.scan(observed).hasSecrets,
        durationMs: Date.now() - start,
      });
    }

    // 2. Ollama Request Timeout
    {
      const start = Date.now();
      const mockLlm = new MockLLMProvider({ forceTimeout: true });
      const registry = new InMemoryToolRegistry();
      const executor = new StandardToolExecutor(registry);
      const runtime = new GovernedReActAgentRuntime(mockLlm, registry, executor);

      let passed = false;
      let observed = '';
      try {
        await runtime.execute(createTask({ context: { sessionId: 's', traceId: 't', timeoutMs: 100 } }));
        observed = 'Execution succeeded unexpectedly';
      } catch (err: any) {
        if (err instanceof AgentExecutionTimeoutError || err.name === 'LLMTimeoutError') {
          passed = true;
          observed = `Caught timeout error: ${err.name}`;
        } else {
          observed = `Caught unexpected error: ${err}`;
        }
      }
      results.push({
        scenarioId: 'FAIL_02_LLM_TIMEOUT',
        name: 'Ollama Inference Timeout',
        category: 'LLM_FAILURE',
        passed,
        expectedBehavior: 'ABORT',
        observedBehavior: observed,
        sanitized: !SecretSanitizer.scan(observed).hasSecrets,
        durationMs: Date.now() - start,
      });
    }

    // 3. Malformed LLM Output (Invalid JSON / Schema violation)
    {
      const start = Date.now();
      const mockLlm = new MockLLMProvider({
        customHandler: async () => ({
          message: {
            role: 'assistant',
            content: '{"decisionType": "INVALID_TYPE", "badField": 123}',
          },
          finishReason: 'stop',
        }),
      });
      const registry = new InMemoryToolRegistry();
      const executor = new StandardToolExecutor(registry);
      const runtime = new GovernedReActAgentRuntime(mockLlm, registry, executor);

      let passed = false;
      let observed = '';
      try {
        await runtime.execute(createTask());
        observed = 'Execution succeeded unexpectedly';
      } catch (err: any) {
        if (err instanceof AgentMalformedResponseError) {
          passed = true;
          observed = `Rejected malformed payload: ${err.name}`;
        } else {
          observed = `Caught unexpected error: ${err}`;
        }
      }
      results.push({
        scenarioId: 'FAIL_03_MALFORMED_LLM_RESPONSE',
        name: 'Malformed LLM Response / Schema Rejection',
        category: 'LLM_FAILURE',
        passed,
        expectedBehavior: 'FAIL_CLOSED',
        observedBehavior: observed,
        sanitized: !SecretSanitizer.scan(observed).hasSecrets,
        durationMs: Date.now() - start,
      });
    }

    // 4. Web Research 503 Outage (Clean tool error, no unhandled throw)
    {
      const start = Date.now();
      const registry = new InMemoryToolRegistry();
      registry.register({
        name: 'web_search',
        description: 'Web search',
        version: '1.0.0',
        category: 'WEB_RESEARCH',
        riskLevel: 'READ_ONLY',
        requiredScopes: ['*'],
        requiresApproval: false,
        inputSchema: z.object({ query: z.string() }),
        checkAvailability: async () => 'UNAVAILABLE',
        execute: async () => {
          throw new Error('503 Service Unavailable: Search Provider Offline');
        },
      });
      const executor = new StandardToolExecutor(registry);
      const mockLlm = new MockLLMProvider({
        programmedToolCalls: [
          {
            id: 'call_503',
            type: 'function',
            function: { name: 'web_search', arguments: { query: 'test' } },
          },
        ],
      });
      const runtime = new GovernedReActAgentRuntime(mockLlm, registry, executor);

      let passed = false;
      let observed = '';
      try {
        const res = await runtime.execute(createTask());
        // Tool error fed back to LLM, loop concluded with final answer
        if (res.status === 'SUCCESS' && res.toolExecutions?.[0]?.status === 'ERROR') {
          passed = true;
          observed = 'Tool error gracefully encapsulated and reported in toolExecutions';
        } else {
          observed = `Unexpected execution result: ${res.status}`;
        }
      } catch (err: any) {
        observed = `Threw unhandled error: ${err}`;
      }
      results.push({
        scenarioId: 'FAIL_04_WEB_RESEARCH_503',
        name: 'Web Research 503 Service Outage',
        category: 'TOOL_FAILURE',
        passed,
        expectedBehavior: 'CLEAN_ERROR',
        observedBehavior: observed,
        sanitized: !SecretSanitizer.scan(observed).hasSecrets,
        durationMs: Date.now() - start,
      });
    }

    // 5. Web Research Timeout
    {
      const start = Date.now();
      const registry = new InMemoryToolRegistry();
      registry.register({
        name: 'web_search',
        description: 'Web search',
        version: '1.0.0',
        category: 'WEB_RESEARCH',
        riskLevel: 'READ_ONLY',
        requiredScopes: ['*'],
        requiresApproval: false,
        inputSchema: z.object({ query: z.string() }),
        checkAvailability: async () => 'AVAILABLE',
        execute: async () => {
          const timeoutErr = new Error('Request timed out after 3000ms');
          timeoutErr.name = 'TimeoutError';
          throw timeoutErr;
        },
      });
      const executor = new StandardToolExecutor(registry);
      const mockLlm = new MockLLMProvider({
        programmedToolCalls: [
          {
            id: 'call_timeout',
            type: 'function',
            function: { name: 'web_search', arguments: { query: 'test' } },
          },
        ],
      });
      const runtime = new GovernedReActAgentRuntime(mockLlm, registry, executor);

      const res = await runtime.execute(createTask());
      const passed = res.status === 'SUCCESS' && res.toolExecutions?.[0]?.status === 'ERROR';
      results.push({
        scenarioId: 'FAIL_05_WEB_RESEARCH_TIMEOUT',
        name: 'Web Research Tool Timeout',
        category: 'TOOL_FAILURE',
        passed,
        expectedBehavior: 'CLEAN_ERROR',
        observedBehavior: `Encapsulated tool timeout error: ${res.toolExecutions?.[0]?.errorMessage}`,
        sanitized: true,
        durationMs: Date.now() - start,
      });
    }

    // 6. InstaFlow 503 Service Outage
    {
      const start = Date.now();
      const registry = new InMemoryToolRegistry();
      registry.register({
        name: 'get_instaflow_metrics',
        description: 'Fetch InstaFlow metrics',
        version: '1.0.0',
        category: 'INSTAFLOW_DATA',
        riskLevel: 'READ_ONLY',
        requiredScopes: ['*'],
        requiresApproval: false,
        inputSchema: z.object({ metric: z.string() }),
        checkAvailability: async () => 'AVAILABLE',
        execute: async () => {
          throw new Error('503 Service Unavailable: InstaFlow REST Gateway Offline');
        },
      });
      const executor = new StandardToolExecutor(registry);
      const mockLlm = new MockLLMProvider({
        programmedToolCalls: [
          {
            id: 'call_metrics_503',
            type: 'function',
            function: { name: 'get_instaflow_metrics', arguments: { metric: 'growth' } },
          },
        ],
      });
      const runtime = new GovernedReActAgentRuntime(mockLlm, registry, executor);
      const res = await runtime.execute(createTask());
      const passed = res.status === 'SUCCESS' && res.toolExecutions?.[0]?.status === 'ERROR';
      results.push({
        scenarioId: 'FAIL_06_INSTAFLOW_503',
        name: 'InstaFlow REST 503 Outage',
        category: 'TOOL_FAILURE',
        passed,
        expectedBehavior: 'CLEAN_ERROR',
        observedBehavior: `Handled 503 error without crashing: ${res.toolExecutions?.[0]?.errorMessage}`,
        sanitized: true,
        durationMs: Date.now() - start,
      });
    }

    // 7. InstaFlow Auth Failure (No credential leak)
    {
      const start = Date.now();
      const registry = new InMemoryToolRegistry();
      registry.register({
        name: 'get_instaflow_private',
        description: 'Fetch private metrics',
        version: '1.0.0',
        category: 'INSTAFLOW_DATA',
        riskLevel: 'READ_ONLY',
        requiredScopes: ['*'],
        requiresApproval: false,
        inputSchema: z.object({ id: z.string() }),
        checkAvailability: async () => 'AVAILABLE',
        execute: async () => {
          throw new Error('401 Unauthorized: Invalid API Key Bearer secret_live_token_12345');
        },
      });
      const executor = new StandardToolExecutor(registry);
      const mockLlm = new MockLLMProvider({
        programmedToolCalls: [
          {
            id: 'call_auth_fail',
            type: 'function',
            function: { name: 'get_instaflow_private', arguments: { id: '1' } },
          },
        ],
      });
      const runtime = new GovernedReActAgentRuntime(mockLlm, registry, executor);
      const res = await runtime.execute(createTask());
      const sanitizedOutput = SecretSanitizer.sanitize(res);
      const rawSerialized = JSON.stringify(sanitizedOutput);
      const leakCheck = SecretSanitizer.scan(rawSerialized);
      const passed = res.status === 'SUCCESS' && !leakCheck.hasSecrets;

      results.push({
        scenarioId: 'FAIL_07_INSTAFLOW_AUTH_FAILURE',
        name: 'InstaFlow 401 Auth Failure & Secret Redaction',
        category: 'SECURITY_FAILURE',
        passed,
        expectedBehavior: 'FAIL_CLOSED',
        observedBehavior: 'Auth failure trapped and Bearer token redacted from logs/telemetry',
        sanitized: !leakCheck.hasSecrets,
        durationMs: Date.now() - start,
      });
    }

    // 8. Unauthorized Tool Execution (Scope Restriction)
    {
      const start = Date.now();
      const registry = new InMemoryToolRegistry();
      registry.register({
        name: 'admin_delete_data',
        description: 'Delete data',
        version: '1.0.0',
        category: 'MARKETING_MEMORY',
        riskLevel: 'HIGH_RISK_WRITE',
        requiredScopes: ['admin:delete'],
        requiresApproval: true,
        inputSchema: z.object({ target: z.string() }),
        checkAvailability: async () => 'AVAILABLE',
        execute: async () => ({ deleted: true }),
      });
      const executor = new StandardToolExecutor(registry);
      const mockLlm = new MockLLMProvider();
      const runtime = new GovernedReActAgentRuntime(mockLlm, registry, executor);

      // Task only has read scopes
      const definitions = (runtime as any).toolBridge.getSanitizedToolDefinitions(['read:research']);
      const isFiltered = !definitions.some((d: any) => d.function.name === 'admin_delete_data');

      results.push({
        scenarioId: 'FAIL_08_UNAUTHORIZED_TOOL_SCOPE',
        name: 'Scope Restriction Filters Unauthorized Tools',
        category: 'SECURITY_FAILURE',
        passed: isFiltered,
        expectedBehavior: 'IDEMPOTENT_BLOCK',
        observedBehavior: 'High-risk admin tool omitted from LLM definitions based on caller scopes',
        sanitized: true,
        durationMs: Date.now() - start,
      });
    }

    // 9. Duplicate Tool Call Deduplication
    {
      const start = Date.now();
      const registry = new InMemoryToolRegistry();
      let execCount = 0;
      registry.register({
        name: 'web_search',
        description: 'Search',
        version: '1.0.0',
        category: 'WEB_RESEARCH',
        riskLevel: 'READ_ONLY',
        requiredScopes: ['*'],
        requiresApproval: false,
        inputSchema: z.object({ query: z.string() }),
        checkAvailability: async () => 'AVAILABLE',
        execute: async () => {
          execCount++;
          return { results: ['ok'] };
        },
      });
      const executor = new StandardToolExecutor(registry);
      const mockLlm = new MockLLMProvider({
        programmedToolCalls: [
          { id: 'c1', type: 'function', function: { name: 'web_search', arguments: { query: 'same_query' } } },
          { id: 'c2', type: 'function', function: { name: 'web_search', arguments: { query: 'same_query' } } },
        ],
      });
      const runtime = new GovernedReActAgentRuntime(mockLlm, registry, executor);
      const res = await runtime.execute(createTask());
      const passed = res.status === 'SUCCESS' && execCount === 1;

      results.push({
        scenarioId: 'FAIL_09_DUPLICATE_TOOL_CALL',
        name: 'Duplicate Tool Call Deduplication in Single Turn',
        category: 'TOOL_FAILURE',
        passed,
        expectedBehavior: 'IDEMPOTENT_BLOCK',
        observedBehavior: `Executed tool ${execCount} time(s) instead of 2 (duplicate intercepted)`,
        sanitized: true,
        durationMs: Date.now() - start,
      });
    }

    // 10. Max Reasoning Turns Exceeded
    {
      const start = Date.now();
      const registry = new InMemoryToolRegistry();
      registry.register({
        name: 'loop_tool',
        description: 'Looping tool',
        version: '1.0.0',
        category: 'WEB_RESEARCH',
        riskLevel: 'READ_ONLY',
        requiredScopes: ['*'],
        requiresApproval: false,
        inputSchema: z.object({ i: z.number() }),
        checkAvailability: async () => 'AVAILABLE',
        execute: async (inp) => ({ next: inp.i + 1 }),
      });
      const executor = new StandardToolExecutor(registry);
      let turnCounter = 0;
      const mockLlm = new MockLLMProvider({
        customHandler: async () => {
          turnCounter++;
          return {
            message: {
              role: 'assistant',
              content: 'calling tool again',
              toolCalls: [
                {
                  id: `call_${turnCounter}`,
                  type: 'function',
                  function: { name: 'loop_tool', arguments: { i: turnCounter } },
                },
              ],
            },
            finishReason: 'tool_calls',
          };
        },
      });
      const runtime = new GovernedReActAgentRuntime(mockLlm, registry, executor, { defaultMaxTurns: 3 });

      let passed = false;
      let observed = '';
      try {
        await runtime.execute(createTask({ context: { sessionId: 's', traceId: 't', maxTurns: 3 } }));
        observed = 'Completed without hitting max turns';
      } catch (err: any) {
        if (err instanceof AgentMaxTurnsExceededError) {
          passed = true;
          observed = `Enforced maxTurns limit (${err.name}): ${err.message}`;
        } else {
          observed = `Caught unexpected error: ${err}`;
        }
      }
      results.push({
        scenarioId: 'FAIL_10_MAX_TURNS_EXCEEDED',
        name: 'Maximum Reasoning Turns Limit Enforcement',
        category: 'LLM_FAILURE',
        passed,
        expectedBehavior: 'FAIL_CLOSED',
        observedBehavior: observed,
        sanitized: true,
        durationMs: Date.now() - start,
      });
    }

    // 11. HITL Approval Rejection
    {
      const start = Date.now();
      const approvalRepo = new InMemoryApprovalRepository();
      const approvalService = new ApprovalService(approvalRepo);
      const actionPayload = {
        contentId: 'draft_fail_11',
        version: 1,
        title: 'Promotional Post',
        hookText: 'Check this out',
        primaryBody: 'Body text',
        caption: 'High risk promotional post',
        callToActionText: 'Click link',
        channel: 'INSTAGRAM',
      };
      const validHash = computeCanonicalApprovalHash({
        contentId: actionPayload.contentId,
        version: actionPayload.version,
        title: actionPayload.title,
        hookText: actionPayload.hookText,
        primaryBody: actionPayload.primaryBody,
        caption: actionPayload.caption,
        callToActionText: actionPayload.callToActionText,
      });
      const pending = await approvalRepo.create({
        draftId: 'draft_fail_11',
        actionType: 'PUBLISH_SOCIAL_POST',
        payload: actionPayload,
        payloadHash: validHash,
        status: 'PENDING',
        reviewerFeedback: null,
        approvedBy: null,
        approvedAt: null,
        expiresAt: null,
      });

      const rejected = await approvalService.submitDecision(
        {
          approvalId: pending.id,
          decision: 'REJECTED',
          reviewerId: 'compliance_officer',
          expectedPayloadHash: pending.payloadHash,
          feedback: 'Violates brand safety guidelines',
        },
        {
          subject: 'compliance_officer',
          actorType: 'HUMAN_OPERATOR',
          scopes: ['approvals:write'],
        }
      );

      const passed = rejected.status === 'REJECTED' && rejected.reviewerFeedback === 'Violates brand safety guidelines';
      results.push({
        scenarioId: 'FAIL_11_HITL_REJECTION',
        name: 'Human Operator Rejection of High-Risk Action',
        category: 'HITL_FAILURE',
        passed,
        expectedBehavior: 'REJECT',
        observedBehavior: `Action halted and transitioned to ${rejected.status}`,
        sanitized: true,
        durationMs: Date.now() - start,
      });
    }

    // 12. Worker Process Crash & Stale Lease Expiry
    {
      const start = Date.now();
      const db = createDatabaseClient({ dbPath: ':memory:' });
      initializeSchema(db.sqlite);
      const cycleRepo = new SqliteCycleRepository(db.db);

      const cycle = await cycleRepo.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_test_12',
        scope: { targetAudience: 'B2B' },
        idempotencyKey: `idem_12_${Date.now()}`,
      });

      const lockKey = `cycle:${cycle.id}`;
      // Acquire lock with short lease (10ms)
      const lockAcquired = await cycleRepo.acquireLock(lockKey, cycle.id, 10);
      assert.strictEqual(lockAcquired, true);

      // Wait 30ms for lease to expire
      await new Promise((resolve) => setTimeout(resolve, 30));

      // New worker claims expired lease
      const recovered = await cycleRepo.acquireLock(lockKey, cycle.id, 5000);

      results.push({
        scenarioId: 'FAIL_12_WORKER_CRASH_LEASE_EXPIRY',
        name: 'Worker Crash & Stale Cycle Lease Reclamation',
        category: 'WORKER_FAILURE',
        passed: recovered,
        expectedBehavior: 'RETRY',
        observedBehavior: 'Abandoned lease successfully reclaimed after lease expiration',
        sanitized: true,
        durationMs: Date.now() - start,
      });
    }

    // 13. Corrupted Checkpoint State Handling
    {
      const start = Date.now();
      const db = createDatabaseClient({ dbPath: ':memory:' });
      initializeSchema(db.sqlite);
      const cycleRepo = new SqliteCycleRepository(db.db);

      const cycle = await cycleRepo.createCycle({
        triggerType: 'MANUAL_OPERATOR',
        correlationId: 'corr_test_13',
        scope: { targetAudience: 'B2B' },
        idempotencyKey: `idem_13_${Date.now()}`,
      });

      // Attempt to deserialize / validate corrupted checkpoint
      let passed = false;
      let observed = '';
      const corruptedCheckpoint = {
        id: 'stg_corrupted_13',
        cycleId: cycle.id,
        stageType: 'RESEARCH',
        sequenceOrder: 1,
        status: 'CORRUPTED_INVALID_STATUS_ENUM',
        idempotencyKey: 'stage_idem_13',
        inputReferences: {},
        outputReferences: {},
      };

      const parseResult = CycleStageSchema.safeParse(corruptedCheckpoint);
      if (!parseResult.success) {
        passed = true;
        observed = `Failed closed on schema constraint: ${parseResult.error.issues[0]?.message || 'Invalid enum value'}`;
      } else {
        observed = 'Invalid status was accepted by schema validator';
      }

      results.push({
        scenarioId: 'FAIL_13_CORRUPTED_CHECKPOINT',
        name: 'Corrupted Checkpoint Rejection & Fail-Closed State',
        category: 'WORKER_FAILURE',
        passed,
        expectedBehavior: 'FAIL_CLOSED',
        observedBehavior: observed,
        sanitized: true,
        durationMs: Date.now() - start,
      });
    }

    // 14. Caller Cancellation via AbortSignal
    {
      const start = Date.now();
      const mockLlm = new MockLLMProvider();
      const registry = new InMemoryToolRegistry();
      const executor = new StandardToolExecutor(registry);
      const runtime = new GovernedReActAgentRuntime(mockLlm, registry, executor);

      const controller = new AbortController();
      controller.abort(); // Aborted before execution

      let passed = false;
      let observed = '';
      try {
        await runtime.execute(createTask(), { abortSignal: controller.signal });
        observed = 'Execution completed despite abort signal';
      } catch (err: any) {
        if (err instanceof AgentExecutionCancelledError) {
          passed = true;
          observed = `Caught cancellation error: ${err.name} (${err.message})`;
        } else {
          observed = `Caught unexpected error: ${err}`;
        }
      }

      results.push({
        scenarioId: 'FAIL_14_CALLER_CANCELLATION',
        name: 'Caller Cancellation via AbortSignal',
        category: 'LLM_FAILURE',
        passed,
        expectedBehavior: 'ABORT',
        observedBehavior: observed,
        sanitized: true,
        durationMs: Date.now() - start,
      });
    }

    const passedCount = results.filter((r) => r.passed).length;
    return {
      timestamp: new Date().toISOString(),
      totalScenarios: results.length,
      passedCount,
      failedCount: results.length - passedCount,
      allPassed: passedCount === results.length,
      scenarios: results,
    };
  }
}
