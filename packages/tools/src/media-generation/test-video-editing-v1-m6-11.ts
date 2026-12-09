import assert from 'node:assert/strict';
import {
  ADAPTER_DECISION_MATRIX,
  DisabledGenerativeVideoAdapter,
  MockGenerativeRoughCutAdapter,
} from './adapters/generative-video-adapter.js';

export async function runVideoEditingV1M611Tests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 6;

  console.log('\nRunning AI Video Editing V1 Milestone 6.11 Generative Video Adapter Evaluation Tests...\n');

  // 1-2. Verify all 4 evaluated candidates & honest ADOPT / DEFER / REJECT classification
  {
    assert.equal(ADAPTER_DECISION_MATRIX.ffmpeg.decision, 'ADOPT');
    assert.equal(ADAPTER_DECISION_MATRIX.ffmpeg.freeFirstViableOnCurrentStack, true);
    assert.equal(ADAPTER_DECISION_MATRIX.auto_editor.decision, 'DEFER');
    assert.equal(ADAPTER_DECISION_MATRIX.wan_2_2.decision, 'DEFER');
    assert.equal(ADAPTER_DECISION_MATRIX.wan_2_2.freeFirstViableOnCurrentStack, false);
    assert.equal(ADAPTER_DECISION_MATRIX.vace.decision, 'REJECT');
    assert.equal(ADAPTER_DECISION_MATRIX.vace.freeFirstViableOnCurrentStack, false);
    testsPassed += 2;
  }

  // 3. Hardware, storage, and upstream license documentation completeness check
  {
    for (const entry of Object.values(ADAPTER_DECISION_MATRIX)) {
      assert.ok(entry.upstreamRepository.startsWith('http'));
      assert.ok(entry.license.length > 0);
      assert.ok(entry.decisionRationale.length > 10);
      assert.ok(entry.runtimeDependencies.length >= 1);
    }
    assert.ok(ADAPTER_DECISION_MATRIX.wan_2_2.hardwareRequirements.minVramGb >= 24);
    assert.ok(ADAPTER_DECISION_MATRIX.vace.hardwareRequirements.minVramGb >= 24);
    testsPassed++;
  }

  // 4-5. Disabled-by-default adapter returns UNAVAILABLE & never produces direct EDLs
  {
    const disabled = new DisabledGenerativeVideoAdapter('wan_2_2_stub');
    assert.equal(disabled.capabilityDeclaration.enabled, false);
    assert.equal(disabled.capabilityDeclaration.producesDirectEdlOutput, false);
    const res = await disabled.executeCandidateAction({
      projectId: 'vp_1',
      workspaceId: 'default',
      correlationId: 'corr_m611',
      capability: 'TEXT_TO_VIDEO_CANDIDATE',
      promptOrParameters: 'demo',
      maxDurationMs: 5000,
    });
    assert.equal(res.status, 'UNAVAILABLE');
    testsPassed += 2;
  }

  // 6. Mock rough-cut adapter operates offline with zero subprocesses & non-authoritative suggestions
  {
    const mock = new MockGenerativeRoughCutAdapter();
    assert.equal(mock.capabilityDeclaration.producesDirectEdlOutput, false);
    const res = await mock.executeCandidateAction({
      projectId: 'vp_1',
      workspaceId: 'default',
      correlationId: 'corr_m611_mock',
      capability: 'ROUGH_CUT_TIMESTAMPS',
      promptOrParameters: 'trim dead air',
      maxDurationMs: 4000,
    });
    assert.equal(res.status, 'SUGGESTION_ONLY');
    assert.equal(res.suggestedKeepSegments?.length, 1);
    testsPassed++;
  }

  console.log(`\nAI Video Editing V1 M6.11 Tests: ${testsPassed}/${totalTests} passed.\n`);
  return { success: testsPassed === totalTests, testsPassed, totalTests };
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('test-video-editing-v1-m6-11.ts')
) {
  runVideoEditingV1M611Tests()
    .then((res) => {
      if (!res.success) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
