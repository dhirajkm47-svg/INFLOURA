import crypto from 'node:crypto';
import {
  MockAgentRuntime,
  AgentRuntimeUnavailableError,
  AgentExecutionTimeoutError,
  AgentExecutionCancelledError,
  AgentMalformedResponseError,
  AgentToolExecutionError,
  AgentMaxTurnsExceededError,
  type AgentTask,
} from './index.js';

/**
 * Test Suite for Agent Runtime Abstraction
 */
export async function runAgentRuntimeTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 13;

  // Helper to create basic task
  const createSampleTask = <T = unknown>(overrides?: Partial<AgentTask<T>>): AgentTask<T> => ({
    id: `task_${crypto.randomUUID()}`,
    taskType: 'MARKETING_SYNTHESIS',
    priority: 'NORMAL',
    input: { topic: 'Creator Growth Strategies', tone: 'Professional' } as unknown as T,
    context: {
      sessionId: `sess_${crypto.randomUUID()}`,
      traceId: `trace_${crypto.randomUUID()}`,
      maxTurns: 5,
      timeoutMs: 5000,
    },
    createdAt: new Date().toISOString(),
    ...overrides,
  });

  // 1. Successful deterministic execution
  const runtime = new MockAgentRuntime();
  const task1 = createSampleTask();
  const res1 = await runtime.execute(task1);

  if (
    res1.status !== 'SUCCESS' ||
    res1.taskId !== task1.id ||
    !res1.executionId.startsWith('exec_') ||
    res1.runtimeName !== 'mock-agent-runtime' ||
    res1.metrics.turnsTaken !== 1 ||
    typeof res1.metrics.durationMs !== 'number' ||
    !res1.startedAt ||
    !res1.completedAt
  ) {
    throw new Error(`Test 1 Failed: Execution result structure unexpected: ${JSON.stringify(res1)}`);
  }
  testsPassed++;

  // 2. APPROVAL_REQUIRED result (Human-in-the-loop boundary)
  const approvalRuntime = new MockAgentRuntime({ requireApproval: true });
  const task2 = createSampleTask();
  const res2 = await approvalRuntime.execute(task2);

  if (
    res2.status !== 'APPROVAL_REQUIRED' ||
    !res2.pendingActions ||
    res2.pendingActions.length !== 1 ||
    res2.pendingActions[0]?.actionType !== 'PUBLISH_SOCIAL_POST' ||
    !res2.pendingActions[0]?.payloadHash ||
    res2.pendingActions[0]?.payloadHash.length !== 64 // SHA-256 hex length
  ) {
    throw new Error(`Test 2 Failed: Approval required result invalid: ${JSON.stringify(res2)}`);
  }
  testsPassed++;

  // 3. Cancellation handling via active AbortSignal
  const cancellingRuntime = new MockAgentRuntime({ simulatedDelayMs: 200 });
  const task3 = createSampleTask();
  const controller3 = new AbortController();

  setTimeout(() => {
    controller3.abort();
  }, 50);

  let caughtCancellation = false;
  try {
    await cancellingRuntime.execute(task3, { abortSignal: controller3.signal });
  } catch (err) {
    if (err instanceof AgentExecutionCancelledError && err.code === 'EXECUTION_CANCELLED') {
      caughtCancellation = true;
    } else {
      throw new Error(`Test 3 Failed: Unexpected error on cancellation: ${err}`);
    }
  }
  if (!caughtCancellation) {
    throw new Error('Test 3 Failed: Cancellation did not throw AgentExecutionCancelledError');
  }
  testsPassed++;

  // 4. Early cancellation before start
  const task4 = createSampleTask();
  const controller4 = new AbortController();
  controller4.abort();

  let caughtEarlyCancellation = false;
  try {
    await runtime.execute(task4, { abortSignal: controller4.signal });
  } catch (err) {
    if (err instanceof AgentExecutionCancelledError && err.code === 'EXECUTION_CANCELLED') {
      caughtEarlyCancellation = true;
    }
  }
  if (!caughtEarlyCancellation) {
    throw new Error('Test 4 Failed: Early cancellation did not throw');
  }
  testsPassed++;

  // 5. Timeout handling when execution exceeds timeoutMs
  const timeoutRuntime = new MockAgentRuntime({ simulatedDelayMs: 300 });
  const task5 = createSampleTask({
    context: {
      sessionId: 'sess_timeout',
      traceId: 'trace_timeout',
      timeoutMs: 50, // Timeout lower than simulated delay
    },
  });

  let caughtTimeout = false;
  try {
    await timeoutRuntime.execute(task5);
  } catch (err) {
    if (
      err instanceof AgentExecutionTimeoutError &&
      err.code === 'EXECUTION_TIMEOUT' &&
      err.timeoutMs === 50
    ) {
      caughtTimeout = true;
    } else {
      throw new Error(`Test 5 Failed: Unexpected error on timeout: ${err}`);
    }
  }
  if (!caughtTimeout) {
    throw new Error('Test 5 Failed: Timeout did not throw AgentExecutionTimeoutError');
  }
  testsPassed++;

  // 6. Unavailable runtime handling
  const unavailableRuntime = new MockAgentRuntime({ forceUnavailable: true });
  const task6 = createSampleTask();

  let caughtUnavailable = false;
  try {
    await unavailableRuntime.execute(task6);
  } catch (err) {
    if (
      err instanceof AgentRuntimeUnavailableError &&
      err.code === 'RUNTIME_UNAVAILABLE' &&
      err.isRetryable === true
    ) {
      caughtUnavailable = true;
    }
  }
  if (!caughtUnavailable) {
    throw new Error('Test 6 Failed: Unavailable runtime did not throw AgentRuntimeUnavailableError');
  }
  testsPassed++;

  // 7. Max turns exceeded error
  const maxTurnsRuntime = new MockAgentRuntime({ forceMaxTurnsExceeded: true });
  const task7 = createSampleTask({
    context: {
      sessionId: 'sess_turns',
      traceId: 'trace_turns',
      maxTurns: 3,
    },
  });

  let caughtMaxTurns = false;
  try {
    await maxTurnsRuntime.execute(task7);
  } catch (err) {
    if (
      err instanceof AgentMaxTurnsExceededError &&
      err.code === 'MAX_TURNS_EXCEEDED' &&
      err.maxTurns === 3
    ) {
      caughtMaxTurns = true;
    }
  }
  if (!caughtMaxTurns) {
    throw new Error('Test 7 Failed: Max turns exceeded did not throw AgentMaxTurnsExceededError');
  }
  testsPassed++;

  // 8. Tool execution error
  const toolErrorRuntime = new MockAgentRuntime({
    forceToolError: { toolName: 'web_scrape', message: 'DNS resolution failure' },
  });
  const task8 = createSampleTask();

  let caughtToolError = false;
  try {
    await toolErrorRuntime.execute(task8);
  } catch (err) {
    if (
      err instanceof AgentToolExecutionError &&
      err.code === 'TOOL_EXECUTION_FAILED' &&
      err.toolName === 'web_scrape'
    ) {
      caughtToolError = true;
    }
  }
  if (!caughtToolError) {
    throw new Error('Test 8 Failed: Tool execution failure did not throw AgentToolExecutionError');
  }
  testsPassed++;

  // 9. Malformed response error
  const malformedRuntime = new MockAgentRuntime({ forceMalformedResponse: true });
  const task9 = createSampleTask();

  let caughtMalformed = false;
  try {
    await malformedRuntime.execute(task9);
  } catch (err) {
    if (err instanceof AgentMalformedResponseError && err.code === 'MALFORMED_RESPONSE') {
      caughtMalformed = true;
    }
  }
  if (!caughtMalformed) {
    throw new Error('Test 9 Failed: Malformed response did not throw AgentMalformedResponseError');
  }
  testsPassed++;

  // 10. Declarative capability discovery
  const capabilities = runtime.getCapabilities();
  if (
    typeof capabilities.supportsToolCalling !== 'boolean' ||
    typeof capabilities.supportsCancellation !== 'boolean' ||
    !Array.isArray(capabilities.supportedModels) ||
    capabilities.supportedModels.length === 0
  ) {
    throw new Error(`Test 10 Failed: Invalid capabilities format: ${JSON.stringify(capabilities)}`);
  }
  testsPassed++;

  // 11. Health check inspection
  const health = await runtime.checkHealth();
  if (
    health.status !== 'HEALTHY' ||
    health.runtimeName !== 'mock-agent-runtime' ||
    health.adapterType !== 'mock' ||
    typeof health.uptimeSeconds !== 'number' ||
    !health.lastCheckedAt
  ) {
    throw new Error(`Test 11 Failed: Health check response invalid: ${JSON.stringify(health)}`);
  }
  testsPassed++;

  // 12. Tool execution event tracking
  const task12 = createSampleTask({
    context: {
      sessionId: 'sess_tools',
      traceId: 'trace_tools',
      availableTools: [
        {
          name: 'keyword_velocity_calc',
          description: 'Calculates velocity of marketing keywords',
          parametersSchema: { type: 'object' },
        },
      ],
    },
  });
  const res12 = await runtime.execute(task12);

  if (
    !res12.toolExecutions ||
    res12.toolExecutions.length !== 1 ||
    res12.toolExecutions[0]?.toolName !== 'keyword_velocity_calc' ||
    res12.toolExecutions[0]?.status !== 'SUCCESS' ||
    res12.metrics.toolExecutionsCount !== 1
  ) {
    throw new Error(`Test 12 Failed: Tool execution events invalid: ${JSON.stringify(res12)}`);
  }
  testsPassed++;

  // 13. Custom handler extensibility
  const customRuntime = new MockAgentRuntime({
    customHandler: async (task, executionId) => ({
      status: 'SUCCESS',
      output: { customField: 'customValue', processedTaskId: task.id },
      summary: `Custom execution for ${executionId}`,
    }),
  });
  const task13 = createSampleTask<{ topic: string }>();
  const res13 = await customRuntime.execute<{ topic: string }, { customField: string }>(task13);

  if (
    res13.status !== 'SUCCESS' ||
    res13.output?.customField !== 'customValue' ||
    !res13.summary?.includes('Custom execution')
  ) {
    throw new Error(`Test 13 Failed: Custom handler result invalid: ${JSON.stringify(res13)}`);
  }
  testsPassed++;

  return {
    success: true,
    testsPassed,
    totalTests,
  };
}

// Direct execution
if (
  process.argv[1]?.endsWith('test-runtime.ts') ||
  process.argv[1]?.endsWith('test-runtime.js')
) {
  runAgentRuntimeTests()
    .then((result) => {
      console.log('Agent Runtime Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Agent Runtime Tests FAILED:', err);
      process.exit(1);
    });
}
