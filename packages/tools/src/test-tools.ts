import crypto from 'node:crypto';
import {
  InMemoryToolRegistry,
  StandardToolExecutor,
  MockTrendReaderTool,
  MockDraftSaverTool,
  MockSocialPublisherTool,
  MockFailingTool,
  MockUnavailableTool,
  MockSlowTool,
  MockInvalidOutputTool,
  type ToolContext,
} from './index.js';

/**
 * Complete Test Suite for INFLOURA Tool System & Registry
 */
export async function runToolSystemTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 18;

  const createSampleContext = (overrides?: Partial<ToolContext>): ToolContext => ({
    executionId: `exec_${crypto.randomUUID()}`,
    taskId: `task_${crypto.randomUUID()}`,
    correlationId: `corr_${crypto.randomUUID()}`,
    identity: {
      subject: 'test_agent',
      scopes: ['*'], // Super-admin by default
    },
    timeoutMs: 5000,
    ...overrides,
  });

  // 1. Successful tool registration
  const registry = new InMemoryToolRegistry();
  const trendReader = new MockTrendReaderTool();
  registry.register(trendReader);

  if (registry.count() !== 1 || !registry.has(trendReader.name) || registry.get(trendReader.name) !== trendReader) {
    throw new Error('Test 1 Failed: Tool registration failed');
  }
  testsPassed++;

  // 2. Duplicate registration rejection
  let duplicateRejected = false;
  try {
    registry.register(trendReader);
  } catch {
    duplicateRejected = true;
  }
  if (!duplicateRejected) {
    throw new Error('Test 2 Failed: Duplicate tool registration was not rejected');
  }
  testsPassed++;

  // Setup standard executor
  const executor = new StandardToolExecutor(registry);

  // 3. Unknown tool rejection
  const resUnknown = await executor.execute({
    toolName: 'non_existent_tool',
    input: {},
    context: createSampleContext(),
  });
  if (resUnknown.status !== 'FAILED' || resUnknown.errorCode !== 'TOOL_NOT_FOUND') {
    throw new Error(`Test 3 Failed: Unknown tool expected TOOL_NOT_FOUND, got ${JSON.stringify(resUnknown)}`);
  }
  testsPassed++;

  // 4. Tool discovery with filters
  const draftSaver = new MockDraftSaverTool();
  const socialPublisher = new MockSocialPublisherTool();
  registry.register(draftSaver);
  registry.register(socialPublisher);

  const discoveryAll = await registry.discover();
  if (discoveryAll.length !== 3 || !discoveryAll.some((d) => d.name === 'mock_social_publisher')) {
    throw new Error(`Test 4 Failed: Tool discovery returned unexpected descriptors: ${JSON.stringify(discoveryAll)}`);
  }

  const discoveryFilter = await registry.discover({ category: 'PUBLISHING' });
  if (discoveryFilter.length !== 1 || discoveryFilter[0]?.name !== 'mock_social_publisher') {
    throw new Error(`Test 4 Failed: Tool category filtering failed`);
  }
  testsPassed++;

  // 5. Availability rejection
  const unavailableTool = new MockUnavailableTool();
  registry.register(unavailableTool);

  const resUnavailable = await executor.execute({
    toolName: unavailableTool.name,
    input: { query: 'test' },
    context: createSampleContext(),
  });
  if (resUnavailable.status !== 'FAILED' || resUnavailable.errorCode !== 'TOOL_UNAVAILABLE') {
    throw new Error(`Test 5 Failed: Unavailable tool expected TOOL_UNAVAILABLE, got ${JSON.stringify(resUnavailable)}`);
  }
  testsPassed++;

  // 6. Valid input execution (Read-Only)
  const resValid = await executor.execute({
    toolName: trendReader.name,
    input: { topic: 'Autonomous Creator Marketing' },
    context: createSampleContext(),
  });
  if (
    resValid.status !== 'SUCCEEDED' ||
    !resValid.output ||
    (resValid.output as any).topic !== 'Autonomous Creator Marketing' ||
    typeof (resValid.output as any).score !== 'number'
  ) {
    throw new Error(`Test 6 Failed: Valid tool execution failed: ${JSON.stringify(resValid)}`);
  }
  testsPassed++;

  // 7. Invalid input rejection (Schema validation)
  const resInvalidInput = await executor.execute({
    toolName: trendReader.name,
    input: { topic: '' }, // Empty topic violates z.string().min(1)
    context: createSampleContext(),
  });
  if (
    resInvalidInput.status !== 'FAILED' ||
    resInvalidInput.errorCode !== 'TOOL_INPUT_VALIDATION_ERROR'
  ) {
    throw new Error(`Test 7 Failed: Invalid input expected TOOL_INPUT_VALIDATION_ERROR, got ${JSON.stringify(resInvalidInput)}`);
  }
  testsPassed++;

  // 8. Invalid output rejection (Schema validation on return value)
  const invalidOutputTool = new MockInvalidOutputTool();
  registry.register(invalidOutputTool);

  const resInvalidOutput = await executor.execute({
    toolName: invalidOutputTool.name,
    input: { ping: 'hello' },
    context: createSampleContext(),
  });
  if (
    resInvalidOutput.status !== 'FAILED' ||
    resInvalidOutput.errorCode !== 'TOOL_OUTPUT_VALIDATION_ERROR'
  ) {
    throw new Error(`Test 8 Failed: Invalid output expected TOOL_OUTPUT_VALIDATION_ERROR, got ${JSON.stringify(resInvalidOutput)}`);
  }
  testsPassed++;

  // 9. Permission success (Explicit matching scope)
  const resPermSuccess = await executor.execute({
    toolName: draftSaver.name,
    input: { title: 'Draft Post', body: 'Draft body' },
    context: createSampleContext({
      identity: {
        subject: 'content_creator_agent',
        scopes: ['content:write'],
      },
    }),
  });
  if (resPermSuccess.status !== 'SUCCEEDED' || !(resPermSuccess.output as any)?.saved) {
    throw new Error(`Test 9 Failed: Explicit permission check failed: ${JSON.stringify(resPermSuccess)}`);
  }
  testsPassed++;

  // 10. Permission denial (Missing required scope)
  const resPermDenied = await executor.execute({
    toolName: draftSaver.name,
    input: { title: 'Draft Post', body: 'Draft body' },
    context: createSampleContext({
      identity: {
        subject: 'read_only_agent',
        scopes: ['content:read'], // Missing 'content:write'
      },
    }),
  });
  if (
    resPermDenied.status !== 'FAILED' ||
    resPermDenied.errorCode !== 'TOOL_PERMISSION_DENIED'
  ) {
    throw new Error(`Test 10 Failed: Expected TOOL_PERMISSION_DENIED, got ${JSON.stringify(resPermDenied)}`);
  }
  testsPassed++;

  // 11. Approval-required result (Human-in-the-loop boundary)
  const resApproval = await executor.execute({
    toolName: socialPublisher.name,
    input: { platform: 'LINKEDIN', text: 'Autonomous campaign post' },
    context: createSampleContext(),
  });
  if (
    resApproval.status !== 'APPROVAL_REQUIRED' ||
    !resApproval.pendingAction ||
    resApproval.pendingAction.actionType !== socialPublisher.name ||
    !resApproval.pendingAction.payloadHash ||
    resApproval.pendingAction.payloadHash.length !== 64
  ) {
    throw new Error(`Test 11 Failed: Expected APPROVAL_REQUIRED with valid pendingAction, got ${JSON.stringify(resApproval)}`);
  }
  testsPassed++;

  // 12. MANDATORY APPROVAL TEST: Verify execute() was NOT called prior to approval
  if (socialPublisher.executionCount !== 0) {
    throw new Error(
      `Test 12 Failed: CRITICAL SAFETY VIOLATION! Tool execute() was called ${socialPublisher.executionCount} times on an approval-required tool!`
    );
  }
  testsPassed++;

  // 13. Cancellation handling via AbortSignal
  const slowTool = new MockSlowTool();
  registry.register(slowTool);

  const controller13 = new AbortController();
  setTimeout(() => controller13.abort(), 30);

  const resCancelled = await executor.execute({
    toolName: slowTool.name,
    input: { delayMs: 200 },
    context: createSampleContext({ abortSignal: controller13.signal }),
  });
  if (resCancelled.status !== 'CANCELLED' || resCancelled.errorCode !== 'TOOL_CANCELLED') {
    throw new Error(`Test 13 Failed: Expected CANCELLED, got ${JSON.stringify(resCancelled)}`);
  }
  testsPassed++;

  // 14. Timeout handling
  const resTimeout = await executor.execute({
    toolName: slowTool.name,
    input: { delayMs: 200 },
    context: createSampleContext({ timeoutMs: 40 }),
  });
  if (resTimeout.status !== 'TIMEOUT' || resTimeout.errorCode !== 'TOOL_TIMEOUT') {
    throw new Error(`Test 14 Failed: Expected TIMEOUT, got ${JSON.stringify(resTimeout)}`);
  }
  testsPassed++;

  // 15. Execution runtime failure
  const failingTool = new MockFailingTool();
  registry.register(failingTool);

  const resFailing = await executor.execute({
    toolName: failingTool.name,
    input: { shouldFail: true },
    context: createSampleContext(),
  });
  if (resFailing.status !== 'FAILED' || resFailing.errorCode !== 'TOOL_EXECUTION_FAILED') {
    throw new Error(`Test 15 Failed: Expected TOOL_EXECUTION_FAILED, got ${JSON.stringify(resFailing)}`);
  }
  testsPassed++;

  // 16. Safe error behavior (no secret leakage)
  const errorPayload = JSON.stringify(resFailing);
  if (
    errorPayload.includes('password') ||
    errorPayload.includes('secret') ||
    errorPayload.includes('token') ||
    errorPayload.includes('Bearer')
  ) {
    throw new Error('Test 16 Failed: Error output leaked sensitive strings');
  }
  testsPassed++;

  // 17. Deterministic execution metadata
  if (
    typeof resValid.metrics.durationMs !== 'number' ||
    !resValid.startedAt ||
    !resValid.completedAt ||
    !resValid.executionId
  ) {
    throw new Error(`Test 17 Failed: Execution metadata incomplete: ${JSON.stringify(resValid)}`);
  }
  testsPassed++;

  // 18. Registry unregister & isolation
  const initialCount = registry.count();
  const unregisterSuccess = registry.unregister(failingTool.name);
  if (!unregisterSuccess || registry.has(failingTool.name) || registry.count() !== initialCount - 1) {
    throw new Error('Test 18 Failed: Unregistering tool failed');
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
  process.argv[1]?.endsWith('test-tools.ts') ||
  process.argv[1]?.endsWith('test-tools.js')
) {
  runToolSystemTests()
    .then((result) => {
      console.log('Tool System Tests PASSED:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('Tool System Tests FAILED:', err);
      process.exit(1);
    });
}
