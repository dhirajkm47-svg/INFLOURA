import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { ZodError } from 'zod';
import {
  createDatabaseClient,
  initializeSchema,
  SqliteContentDraftRepository,
  ImmutableDraftError,
} from '@infloura/database';
import {
  ContentGenerationEngine,
  validateDraftCopySafety,
  type ContentGenerationInput,
  type GeneratedContent,
} from './content-generation/index.js';
import { mockStrategyReel } from './content-generation/mock-generation-data.js';
import { MockContentGenerationProvider } from './content-generation/mock-provider.js';
import { StageRunner } from './orchestrator/stage-runner.js';
import { InMemoryCycleRepository } from './orchestrator/mock-cycle-repository.js';
import { computeCanonicalApprovalHash } from './approval/hasher.js';
import { InMemoryApprovalRepository } from './approval/index.js';
import {
  ExecutionGateway,
  InMemoryOutboxRepository,
  ApprovalTamperError,
} from './execution/index.js';
import type { MarketingCycle } from '@infloura/schemas';

export async function runAiOverwritingPreventionTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  console.log('\nRunning P&E-QUALITY-006B: AI Content Integrity & Overwriting Prevention Suite...\n');
  let testsPassed = 0;
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-quality-006b-'));
  const dbPath = path.join(tempDir, 'test-quality-006b.db');

  const dbInstance = createDatabaseClient({ dbPath, wal: false });
  initializeSchema(dbInstance);

  const draftsRepo = new SqliteContentDraftRepository(dbInstance.db);

  try {
    // --------------------------------------------------------------------------
    // Test 1: ImmutableDraftError blocks sequential modification of APPROVED & PUBLISHED drafts
    // --------------------------------------------------------------------------
    const approvedDraft = await draftsRepo.create({
      platform: 'INSTAGRAM',
      format: 'POST',
      status: 'APPROVED',
      hook: { hookText: 'Original Approved Hook' },
      body: 'Original Approved Body text.',
      callToAction: 'Original Approved CTA',
      hashtags: ['#approved'],
      visualSuggestions: [],
      payloadHash: 'hash_approved_1',
    });

    await assert.rejects(
      async () => {
        await draftsRepo.updateContent(approvedDraft.id, {
          body: 'Unauthorized overwrite attempt by AI background worker',
        });
      },
      (err: any) => {
        assert.ok(err instanceof ImmutableDraftError, `Expected ImmutableDraftError, got: ${err}`);
        assert.equal(err.status, 'APPROVED');
        return true;
      }
    );

    const reloadedApproved = await draftsRepo.getById(approvedDraft.id);
    assert.equal(reloadedApproved?.body, 'Original Approved Body text.', 'Approved draft body must remain untouched');

    const publishedDraft = await draftsRepo.create({
      platform: 'INSTAGRAM',
      format: 'POST',
      status: 'PUBLISHED',
      hook: { hookText: 'Live Published Hook' },
      body: 'Live Published Body.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_published_1',
    });

    await assert.rejects(
      async () => {
        await draftsRepo.updateContent(publishedDraft.id, {
          hook: { hookText: 'Silent AI rewrite of published content' },
        });
      },
      (err: any) => {
        assert.ok(err instanceof ImmutableDraftError);
        assert.equal(err.status, 'PUBLISHED');
        return true;
      }
    );
    console.log('  [PASS] 1. ImmutableDraftError strictly blocks sequential content modification of APPROVED and PUBLISHED drafts');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 2: Missing draft update returns null cleanly without throwing or phantom update
    // --------------------------------------------------------------------------
    const nonExistentId = 'drf_non_existent_random_id';
    const missingRes = await draftsRepo.updateContent(nonExistentId, {
      body: 'Body for ghost draft',
    });
    assert.equal(missingRes, null, 'Updating non-existent draft must return null');
    console.log('  [PASS] 2. Missing draft updateContent returns null cleanly without error or phantom write');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 3: Concurrency Defense — Atomic SQL WHERE prevents stale update race on APPROVED transition
    // --------------------------------------------------------------------------
    const concurrentDraft = await draftsRepo.create({
      platform: 'INSTAGRAM',
      format: 'POST',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Concurrent Hook Baseline' },
      body: 'Initial Body Before Race',
      callToAction: 'Initial CTA',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_concurrent_1',
    });

    // Simulate concurrent approval racing with a background content update
    let updateContentThrew = false;
    let updateContentError: any = null;

    await Promise.all([
      // Worker A approves the draft
      draftsRepo.updateStatus(concurrentDraft.id, 'APPROVED'),
      // Worker B attempts to update the content simultaneously
      draftsRepo.updateContent(concurrentDraft.id, {
        body: 'Stale AI worker rewrite that raced with human approval',
      }).catch((err) => {
        updateContentThrew = true;
        updateContentError = err;
      }),
    ]);

    const finalDraftState = await draftsRepo.getById(concurrentDraft.id);
    assert.equal(finalDraftState?.status, 'APPROVED', 'Draft must be in APPROVED status');
    // Because the draft was approved, either updateContent completed before approval or threw ImmutableDraftError
    if (finalDraftState?.body === 'Stale AI worker rewrite that raced with human approval') {
      // If it updated before approval, status must have been PENDING_APPROVAL when written
      assert.equal(updateContentThrew, false);
    } else {
      // The update occurred after or during approval: it was blocked by atomic SQL WHERE and threw ImmutableDraftError
      assert.ok(updateContentThrew, 'updateContent must throw when draft is approved');
      assert.ok(updateContentError instanceof ImmutableDraftError);
      assert.equal(finalDraftState?.body, 'Initial Body Before Race', 'Approved draft body must NOT be overwritten');
    }
    console.log('  [PASS] 3. Concurrency Defense: Atomic SQL condition prevents overwriting draft once APPROVED');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 4: Concurrency Defense — Transition to PUBLISHED blocks simultaneous content update
    // --------------------------------------------------------------------------
    const publishedRaceDraft = await draftsRepo.create({
      platform: 'INSTAGRAM',
      format: 'POST',
      status: 'PENDING_APPROVAL',
      hook: { hookText: 'Publish Race Hook' },
      body: 'Original Published Race Body',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_pub_race_1',
    });

    await draftsRepo.updateStatus(publishedRaceDraft.id, 'PUBLISHED');

    await assert.rejects(
      async () => {
        await draftsRepo.updateContent(publishedRaceDraft.id, {
          body: 'Attempted overwrite after publication transition',
        });
      },
      (err: any) => {
        assert.ok(err instanceof ImmutableDraftError);
        assert.equal(err.status, 'PUBLISHED');
        return true;
      }
    );
    console.log('  [PASS] 4. Concurrency Defense: Transition to PUBLISHED strictly rejects subsequent content update');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 5: Authorized draft updates succeed atomically on permitted statuses (DRAFT, PENDING_APPROVAL, REJECTED)
    // --------------------------------------------------------------------------
    const normalDraft = await draftsRepo.create({
      platform: 'INSTAGRAM',
      format: 'POST',
      status: 'DRAFT',
      hook: { hookText: 'Draft State Hook' },
      body: 'Draft State Body.',
      hashtags: [],
      visualSuggestions: [],
      payloadHash: 'hash_draft_1',
    });

    const updatedDraft = await draftsRepo.updateContent(normalDraft.id, {
      body: 'Updated body in DRAFT status.',
      hashtags: ['#updated'],
    });
    assert.equal(updatedDraft?.body, 'Updated body in DRAFT status.');
    assert.deepEqual(updatedDraft?.hashtags, ['#updated']);

    await draftsRepo.updateStatus(normalDraft.id, 'REJECTED');
    const updatedRejected = await draftsRepo.updateContent(normalDraft.id, {
      body: 'Revised body after reviewer rejected draft.',
    });
    assert.equal(updatedRejected?.body, 'Revised body after reviewer rejected draft.');
    console.log('  [PASS] 5. Authorized draft updates succeed on DRAFT and REJECTED statuses');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 6: Fix B — StageRunner derives version once and calculates matching canonical approval hash for v1, v2, v3
    // --------------------------------------------------------------------------
    const cycleRepo = new InMemoryCycleRepository();
    const mockCycle = {
      id: 'cycle_stage7_version_test',
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_v',
      state: 'RUNNING',
      currentStage: 'HUMAN_APPROVAL',
      scope: { channel: 'INSTAGRAM' },
      researchSignalIds: [],
      trendSignalIds: [],
      opportunityIds: [],
      strategyPlanId: 'strat_v',
      generatedContentDraftIds: ['draft_v2_custom_001'],
      approvalRequestIds: [],
      outboxMessageIds: [],
      observationIds: [],
      evaluationIds: [],
      learningIds: [],
      proposalIds: [],
      idempotencyKey: 'idem_stage7_v',
      metadata: {},
      createdAt: new Date().toISOString(),
    } as unknown as MarketingCycle;

    // Test with Version 2 content draft
    const v2GeneratedContent: Partial<GeneratedContent> = {
      id: 'draft_v2_custom_001',
      title: 'Headline for Revision V2',
      hookText: 'Hook for Revision V2',
      primaryBody: 'Body content for Revision V2',
      caption: 'Caption for Revision V2',
      callToActionText: 'CTA for Revision V2',
      keywordTrigger: 'GROW',
      hashtags: ['#v2', '#growth'],
      visualSuggestions: ['Dynamic camera angle'],
      version: 2,
    };

    await cycleRepo.createStage({
      cycleId: mockCycle.id,
      stageType: 'CONTENT_GENERATION',
      sequenceOrder: 4,
      status: 'COMPLETED',
      idempotencyKey: 'stg_5_v2',
      outputReferences: {
        generatedContent: v2GeneratedContent,
        generatedContentDraftIds: ['draft_v2_custom_001'],
      },
    });

    const mockApprovalRepo: any = {
      created: [] as any[],
      async list(filter: any) {
        return this.created.filter((r: any) => r.draftId === filter.draftId);
      },
      async create(req: any) {
        const item = { ...req, id: `appr_${Date.now()}` };
        this.created.push(item);
        return item;
      },
    };

    const runner = new StageRunner({
      cycleRepo: cycleRepo as any,
      webResearchTool: {} as any,
      trendEngine: {} as any,
      opportunityEngine: {} as any,
      contentStrategyEngine: {} as any,
      contentGenerationEngine: {} as any,
      approvalService: {} as any,
      approvalRepo: mockApprovalRepo,
      executionGateway: {} as any,
      analyticsEngine: {} as any,
      performanceEvaluator: {} as any,
      learningEngine: {} as any,
      measurementRepo: {} as any,
      baselineRepo: {} as any,
      evaluationRepo: {} as any,
      learningRepo: {} as any,
      experimentRepo: {} as any,
      draftsRepo,
      optimizationEngine: {} as any,
    });

    await runner.executeStage(
      mockCycle,
      {
        id: 'stg_7_v2',
        cycleId: mockCycle.id,
        stageType: 'HUMAN_APPROVAL',
        sequenceOrder: 6,
        status: 'PENDING',
        attemptCount: 1,
        maxAttempts: 3,
        idempotencyKey: 'stg_7_idem_v2',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as any
    );

    const createdApprovalV2 = mockApprovalRepo.created[0];
    assert.ok(createdApprovalV2);
    assert.equal(createdApprovalV2.payload.version, 2, 'Approval payload version must be 2');

    // Expected canonical hash computed strictly with version 2
    const expectedHashV2 = computeCanonicalApprovalHash({
      contentId: 'draft_v2_custom_001',
      version: 2,
      title: 'Headline for Revision V2',
      hookText: 'Hook for Revision V2',
      primaryBody: 'Body content for Revision V2',
      caption: 'Caption for Revision V2',
      callToActionText: 'CTA for Revision V2',
      keywordTrigger: 'GROW',
      structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
    });

    assert.equal(
      createdApprovalV2.payloadHash,
      expectedHashV2,
      'Approval payloadHash must be computed with canonical version 2'
    );
    console.log('  [PASS] 6. Fix B: StageRunner derives version once and calculates exact matching canonical hash for version 2');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 7: Fix B — ExecutionGateway cryptographic verification succeeds for version 2 and fails on tamper
    // --------------------------------------------------------------------------
    const approvalRepoMem = new InMemoryApprovalRepository();
    const outboxRepoMem = new InMemoryOutboxRepository();
    const gateway = new ExecutionGateway(approvalRepoMem, outboxRepoMem);

    const validV2Approval = await approvalRepoMem.create({
      draftId: 'draft_v2_custom_001',
      actionType: 'PUBLISH_SOCIAL_POST',
      status: 'APPROVED',
      approvedBy: 'human_operator_dhiraj',
      approvedAt: new Date().toISOString(),
      payloadHash: expectedHashV2,
      payload: {
        contentId: 'draft_v2_custom_001',
        version: 2,
        title: 'Headline for Revision V2',
        hookText: 'Hook for Revision V2',
        primaryBody: 'Body content for Revision V2',
        caption: 'Caption for Revision V2',
        callToActionText: 'CTA for Revision V2',
        keywordTrigger: 'GROW',
        structuredContent: { reelType: 'MOTIVATIONAL', targetDurationSec: 15 },
      },
    });

    // 7a. Gateway verification succeeds with matching version 2
    const enqueueResult = await gateway.enqueueAction({
      approvalId: validV2Approval.id,
      contentId: 'draft_v2_custom_001',
      contentVersion: 2,
      actionType: 'PUBLISH_INSTAGRAM_POST',
      channel: 'INSTAGRAM',
    });
    assert.equal(enqueueResult.enqueued, true);

    // 7b. Gateway verification fails if version is tampered
    await assert.rejects(
      async () => {
        await gateway.enqueueAction({
          approvalId: validV2Approval.id,
          contentId: 'draft_v2_custom_001',
          contentVersion: 1, // Mismatched contentVersion
          actionType: 'PUBLISH_INSTAGRAM_POST',
          channel: 'INSTAGRAM',
        });
      },
      (err: any) => {
        assert.ok(err instanceof ApprovalTamperError);
        return true;
      }
    );
    console.log('  [PASS] 7. Fix B: ExecutionGateway cryptographic verification succeeds for v2 and rejects tampered version');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 8: Fix C — ContentGenerationEngine strictly rejects adversarial protectedFields
    // --------------------------------------------------------------------------
    const engine = new ContentGenerationEngine(new MockContentGenerationProvider());

    const adversarialFields = [
      'constructor',
      'prototype',
      '__proto__',
      'qualityReport',
      'generationMetadata',
      'unknownMaliciousProperty',
    ];

    for (const field of adversarialFields) {
      await assert.rejects(
        async () => {
          await engine.generate({
            strategy: mockStrategyReel,
            protectedFields: [field as any],
            existingDraftContent: {
              [field]: 'Adversarial payload injection',
            },
          });
        },
        (err: any) => {
          assert.ok(err instanceof ZodError, `Expected ZodError for invalid protectedField "${field}", got: ${err}`);
          return true;
        }
      );
    }
    console.log('  [PASS] 8. Fix C: ContentGenerationEngine strictly rejects adversarial & internal protectedFields');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 9: Fix C — ContentGenerationEngine rejects malformed protected values & ignores non-own properties
    // --------------------------------------------------------------------------
    // 9a. Malformed hookText (null)
    await assert.rejects(
      async () => {
        await engine.generate({
          strategy: mockStrategyReel,
          protectedFields: ['hookText'],
          existingDraftContent: {
            hookText: null, // Invalid: hookText must be a non-empty string
          },
        });
      },
      (err: any) => {
        assert.ok(err.message.includes('Protected field "hookText" contains invalid or malformed content'));
        return true;
      }
    );

    // 9b. Malformed hashtags (number instead of array of strings)
    await assert.rejects(
      async () => {
        await engine.generate({
          strategy: mockStrategyReel,
          protectedFields: ['hashtags'],
          existingDraftContent: {
            hashtags: 12345, // Invalid: hashtags must be array
          },
        });
      },
      (err: any) => {
        assert.ok(err.message.includes('Protected field "hashtags" contains invalid or malformed content'));
        return true;
      }
    );

    // 9c. Prototype pollution test: inherited properties are not treated as own values
    const prototypeInjectedObject = Object.create({ hookText: 'Inherited from prototype' });
    const protoGenResult = await engine.generate({
      strategy: mockStrategyReel,
      protectedFields: ['hookText'],
      existingDraftContent: prototypeInjectedObject,
    });
    assert.notEqual(
      protoGenResult.content.hookText,
      'Inherited from prototype',
      'Engine must NOT copy properties inherited from prototype chain'
    );
    console.log('  [PASS] 9. Fix C: ContentGenerationEngine rejects malformed values and ignores prototype-chain properties');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 10: Fix C — ContentGenerationEngine bitwise preserves legitimate protected content fields
    // --------------------------------------------------------------------------
    const legitimateInput: ContentGenerationInput = {
      strategy: mockStrategyReel,
      protectedFields: ['hookText', 'caption', 'callToActionText', 'hashtags'],
      existingDraftContent: {
        hookText: 'USER_LOCKED_HOOK: Stop scrolling right now.',
        caption: 'USER_LOCKED_CAPTION: Automated leads made easy.',
        callToActionText: 'USER_LOCKED_CTA: Comment SYSTEM below.',
        hashtags: ['#infloura', '#automation', '#b2b'],
      },
    };

    const legitimateResult = await engine.generate(legitimateInput);
    assert.equal(legitimateResult.content.hookText, 'USER_LOCKED_HOOK: Stop scrolling right now.');
    assert.equal(legitimateResult.content.caption, 'USER_LOCKED_CAPTION: Automated leads made easy.');
    assert.equal(legitimateResult.content.callToActionText, 'USER_LOCKED_CTA: Comment SYSTEM below.');
    assert.deepEqual(legitimateResult.content.hashtags, ['#infloura', '#automation', '#b2b']);
    // Check that internal generationMetadata was NOT overwritten
    assert.ok(legitimateResult.content.generationMetadata.payloadHash);
    assert.ok(legitimateResult.content.qualityReport);
    console.log('  [PASS] 10. Fix C: ContentGenerationEngine bitwise preserves legitimate user-locked content fields');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 11: Fix D — StageRunner preserves intentional empty strings without replacing with boilerplate
    // --------------------------------------------------------------------------
    const emptyStringCycle = new InMemoryCycleRepository();
    const cycleEmpty = {
      id: 'cycle_stage7_empty_test',
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_empty',
      state: 'RUNNING',
      currentStage: 'HUMAN_APPROVAL',
      scope: { channel: 'INSTAGRAM' },
      researchSignalIds: [],
      trendSignalIds: [],
      opportunityIds: [],
      strategyPlanId: 'strat_empty',
      generatedContentDraftIds: ['draft_empty_001'],
      approvalRequestIds: [],
      outboxMessageIds: [],
      observationIds: [],
      evaluationIds: [],
      learningIds: [],
      proposalIds: [],
      idempotencyKey: 'idem_empty_1',
      metadata: {},
      createdAt: new Date().toISOString(),
    } as unknown as MarketingCycle;

    const emptyGeneratedContent: Partial<GeneratedContent> = {
      id: 'draft_empty_001',
      title: 'Valid Non-Empty Title',
      hookText: 'Valid Non-Empty Hook',
      primaryBody: 'Valid Non-Empty Primary Body',
      caption: '', // Explicit intentional empty caption
      callToActionText: 'Valid Non-Empty CTA',
      keywordTrigger: 'START',
      hashtags: [], // Explicit intentional empty array
      visualSuggestions: [],
      version: 1,
    };

    await emptyStringCycle.createStage({
      cycleId: cycleEmpty.id,
      stageType: 'CONTENT_GENERATION',
      sequenceOrder: 4,
      status: 'COMPLETED',
      idempotencyKey: 'stg_5_empty',
      outputReferences: {
        generatedContent: emptyGeneratedContent,
        generatedContentDraftIds: ['draft_empty_001'],
      },
    });

    const mockApprovalRepoEmpty: any = {
      created: [] as any[],
      async list(filter: any) {
        return this.created.filter((r: any) => r.draftId === filter.draftId);
      },
      async create(req: any) {
        const item = { ...req, id: `appr_${Date.now()}` };
        this.created.push(item);
        return item;
      },
    };

    const runnerEmpty = new StageRunner({
      cycleRepo: emptyStringCycle as any,
      webResearchTool: {} as any,
      trendEngine: {} as any,
      opportunityEngine: {} as any,
      contentStrategyEngine: {} as any,
      contentGenerationEngine: {} as any,
      approvalService: {} as any,
      approvalRepo: mockApprovalRepoEmpty,
      executionGateway: {} as any,
      analyticsEngine: {} as any,
      performanceEvaluator: {} as any,
      learningEngine: {} as any,
      measurementRepo: {} as any,
      baselineRepo: {} as any,
      evaluationRepo: {} as any,
      learningRepo: {} as any,
      experimentRepo: {} as any,
      draftsRepo,
      optimizationEngine: {} as any,
    });

    await runnerEmpty.executeStage(
      cycleEmpty,
      {
        id: 'stg_7_empty',
        cycleId: cycleEmpty.id,
        stageType: 'HUMAN_APPROVAL',
        sequenceOrder: 6,
        status: 'PENDING',
        attemptCount: 1,
        maxAttempts: 3,
        idempotencyKey: 'stg_7_idem_empty',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as any
    );

    const createdApprovalEmpty = mockApprovalRepoEmpty.created[0];
    assert.equal(
      createdApprovalEmpty.payload.caption,
      '',
      'Intentional empty string caption must be preserved (not replaced with boilerplate)'
    );
    console.log('  [PASS] 11. Fix D: StageRunner preserves intentional empty strings without replacing with boilerplate');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 12: Fix D — StageRunner uses fallback copy for genuinely undefined / null optional fields
    // --------------------------------------------------------------------------
    const cycleNull = new InMemoryCycleRepository();
    const cycleNullObj = {
      id: 'cycle_stage7_null_test',
      triggerType: 'MANUAL_OPERATOR',
      correlationId: 'corr_test_null',
      state: 'RUNNING',
      currentStage: 'HUMAN_APPROVAL',
      scope: { channel: 'INSTAGRAM' },
      researchSignalIds: [],
      trendSignalIds: [],
      opportunityIds: [],
      strategyPlanId: 'strat_null',
      generatedContentDraftIds: ['draft_null_001'],
      approvalRequestIds: [],
      outboxMessageIds: [],
      observationIds: [],
      evaluationIds: [],
      learningIds: [],
      proposalIds: [],
      idempotencyKey: 'idem_null_1',
      metadata: {},
      createdAt: new Date().toISOString(),
    } as unknown as MarketingCycle;

    const nullGeneratedContent: Record<string, unknown> = {
      id: 'draft_null_001',
      title: undefined,
      caption: undefined,
      keywordTrigger: undefined,
      version: 1,
    };

    await cycleNull.createStage({
      cycleId: cycleNullObj.id,
      stageType: 'CONTENT_GENERATION',
      sequenceOrder: 4,
      status: 'COMPLETED',
      idempotencyKey: 'stg_5_null',
      outputReferences: {
        generatedContent: nullGeneratedContent,
        generatedContentDraftIds: ['draft_null_001'],
      },
    });

    const mockApprovalRepoNull: any = {
      created: [] as any[],
      async list(filter: any) {
        return this.created.filter((r: any) => r.draftId === filter.draftId);
      },
      async create(req: any) {
        const item = { ...req, id: `appr_${Date.now()}` };
        this.created.push(item);
        return item;
      },
    };

    const runnerNull = new StageRunner({
      cycleRepo: cycleNull as any,
      webResearchTool: {} as any,
      trendEngine: {} as any,
      opportunityEngine: {} as any,
      contentStrategyEngine: {} as any,
      contentGenerationEngine: {} as any,
      approvalService: {} as any,
      approvalRepo: mockApprovalRepoNull,
      executionGateway: {} as any,
      analyticsEngine: {} as any,
      performanceEvaluator: {} as any,
      learningEngine: {} as any,
      measurementRepo: {} as any,
      baselineRepo: {} as any,
      evaluationRepo: {} as any,
      learningRepo: {} as any,
      experimentRepo: {} as any,
      draftsRepo,
      optimizationEngine: {} as any,
    });

    await runnerNull.executeStage(
      cycleNullObj,
      {
        id: 'stg_7_null',
        cycleId: cycleNullObj.id,
        stageType: 'HUMAN_APPROVAL',
        sequenceOrder: 6,
        status: 'PENDING',
        attemptCount: 1,
        maxAttempts: 3,
        idempotencyKey: 'stg_7_idem_null',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      } as any
    );

    const createdApprovalNull = mockApprovalRepoNull.created[0];
    assert.equal(createdApprovalNull.payload.title, '10x Your Organic Instagram Leads');
    assert.equal(createdApprovalNull.payload.caption, 'Automated leads made simple. Comment FLOW.');
    assert.equal(createdApprovalNull.payload.keywordTrigger, 'FLOW');
    console.log('  [PASS] 12. Fix D: StageRunner applies safe fallbacks for genuinely undefined fields');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 13: Fix E — Claim Safety: Normalization catches whitespace, newline, and punctuation variations
    // --------------------------------------------------------------------------
    const variationsToCatch = [
      'We are the #1   platform in automation',
      'The #1\nplatform for creators',
      'Recognized as #1-platform globally',
      'Our #1_tool delivers results',
      'We promise 100%, success for every business',
      'Guaranteed, 100% on every campaign',
      'Experience 10x-guaranteed pipeline growth',
    ];

    for (const text of variationsToCatch) {
      const check = validateDraftCopySafety(text);
      assert.equal(
        check.isValid,
        false,
        `Expected claim violation for variation: "${text}"`
      );
      assert.ok(check.prohibitedSuperlativesFound.length > 0);
    }
    console.log('  [PASS] 13. Fix E: Claim safety catches whitespace, newline, and punctuation variations');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 14: Fix E — Claim Safety: Unicode homoglyphs and case variations are detected
    // --------------------------------------------------------------------------
    // Cyrillic 'ѕ' in '100% ѕuccess'
    const cyrillicCheck = validateDraftCopySafety('We guarantee 100% ѕuccess in your pipeline');
    assert.equal(cyrillicCheck.isValid, false);
    assert.ok(cyrillicCheck.prohibitedSuperlativesFound.includes('100% success'));

    // UPPERCASE variation
    const upperCheck = validateDraftCopySafety('WE ARE THE #1 PLATFORM FOR B2B INSTAGRAM GROWTH');
    assert.equal(upperCheck.isValid, false);
    assert.ok(upperCheck.prohibitedSuperlativesFound.includes('#1 platform'));
    console.log('  [PASS] 14. Fix E: Claim safety detects Unicode homoglyphs and case variations');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 15: Fix E — Claim Safety: Multi-name and customer persona fake testimonials are detected
    // --------------------------------------------------------------------------
    const fakeTestimonials = [
      'Emily from Chicago said this tool doubled our sales in two days',
      'Dhiraj from London stated our conversion surged by 400%',
      'Customer Dave made $50,000 in two weeks using this software',
      'Client Lisa earned $10,000 using our system',
    ];

    for (const testimonial of fakeTestimonials) {
      const check = validateDraftCopySafety(testimonial);
      assert.equal(
        check.isValid,
        false,
        `Expected fake testimonial detection for: "${testimonial}"`
      );
      assert.ok(check.fabricatedTestimonialsFound.length > 0);
    }
    console.log('  [PASS] 15. Fix E: Claim safety catches diverse names and customer earning claims');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 16: Fix E — Claim Safety: Legitimate marketing copy passes cleanly with zero false positives
    // --------------------------------------------------------------------------
    const legitimateMarketingTexts = [
      'Automate your Instagram DMs with official Meta APIs. Comment FLOW.',
      'Our software helps marketing teams save hours every single week.',
      'Scale your business with verified, data-backed organic strategies.',
      'Deliver lead magnet assets instantly upon customer keyword trigger.',
      'Discover how top creators build reliable engagement loops.',
    ];

    for (const copy of legitimateMarketingTexts) {
      const check = validateDraftCopySafety(copy);
      assert.equal(
        check.isValid,
        true,
        `Legitimate copy should pass without false positive: "${copy}"`
      );
      assert.equal(check.warnings.length, 0);
    }
    console.log('  [PASS] 16. Fix E: Legitimate marketing copy passes cleanly with zero false positives');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 17: Fix E — Direct API draft ingestion rejects prohibited superlatives with clean message
    // --------------------------------------------------------------------------
    const badApiDraftCopy = 'Sign up for the #1-platform and get 100% success guaranteed.';
    const apiCheck = validateDraftCopySafety(badApiDraftCopy);
    assert.equal(apiCheck.isValid, false);
    assert.ok(apiCheck.prohibitedSuperlativesFound.length >= 2);
    console.log('  [PASS] 17. Fix E: API copy validation correctly catches prohibited superlatives');
    testsPassed++;

    console.log(`\nP&E-QUALITY-006B Suite Passed: ${testsPassed}/17 tests passing (100%)\n`);
    return { success: true, testsPassed, totalTests: 17 };
  } finally {
    dbInstance.close();
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

if (process.argv[1]?.includes('test-ai-overwriting-prevention')) {
  runAiOverwritingPreventionTests().catch((err) => {
    console.error('Test suite failed:', err);
    process.exit(1);
  });
}
