import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import type { RenderedMediaAsset } from '@infloura/schemas';
import { createSyntheticMp4Buffer } from '../media-generation/smoke-test.js';
import {
  ApprovalService,
  InMemoryApprovalRepository,
  computeCanonicalApprovalHash,
  MediaAssetNotFoundError,
  MediaIntegrityCompromisedError,
} from './index.js';
import {
  ExecutionGateway,
  InMemoryOutboxRepository,
  ApprovalTamperError,
} from '../execution/index.js';

/**
 * Step 54.5: Physical Media Verification in Approval & Execution Gateways Test Suite
 */
export async function runStep545ApprovalMediaVerificationTests(): Promise<{
  success: boolean;
  testsPassed: number;
  totalTests: number;
}> {
  let testsPassed = 0;
  const totalTests = 10;

  console.log('\nRunning Step 54.5: Approval & Execution Media Verification Tests...\n');

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'infloura-step545-'));

  try {
    // 1. Create a synthetic valid MP4 file on disk
    const validMp4Buf = createSyntheticMp4Buffer({ durationSeconds: 5 });
    const validMp4Path = path.join(tempDir, 'ast_reel_test_valid.mp4');
    await fs.writeFile(validMp4Path, validMp4Buf);
    const validSha256 = crypto.createHash('sha256').update(validMp4Buf).digest('hex');

    const validMediaAsset: RenderedMediaAsset = {
      assetId: 'ast_reel_test_valid',
      draftId: 'drf_reel_101',
      mediaType: 'VIDEO_REEL',
      storageMode: 'LOCAL_FILE',
      filePath: validMp4Path,
      localPreviewUrl: '/v1/media/reels/ast_reel_test_valid.mp4',
      publicMediaUrl: null,
      durationSeconds: 5,
      dimensions: { width: 1080, height: 1920 },
      fps: 30,
      codec: { video: 'h264', audio: 'aac' },
      sha256Hash: validSha256,
      fileSizeBytes: validMp4Buf.length,
      renderedAt: new Date().toISOString(),
      rendererEngine: 'ffmpeg',
      isMock: false,
      safeZone: { topMarginPx: 220, bottomMarginPx: 380, leftMarginPx: 80, rightMarginPx: 140 },
    };

    const humanIdentity = {
      subject: 'human_operator_step545',
      actorType: 'HUMAN_OPERATOR' as const,
      scopes: ['approvals:write', 'approvals:read', 'outbox:write'],
    };

    // --------------------------------------------------------------------------
    // Test 1: Approval Rejection when attached media file is missing on disk
    // --------------------------------------------------------------------------
    const missingAsset: RenderedMediaAsset = {
      ...validMediaAsset,
      assetId: 'ast_reel_missing',
      filePath: path.join(tempDir, 'ast_reel_nonexistent.mp4'),
    };

    const payloadMissing = {
      contentId: 'drf_reel_missing',
      version: 1,
      title: 'Missing Reel',
      hookText: 'Hook for missing',
      primaryBody: 'Body for missing',
      caption: 'Caption',
      callToActionText: '',
      structuredContent: { mediaAsset: missingAsset },
      mediaAsset: missingAsset,
    };
    const hashMissing = computeCanonicalApprovalHash(payloadMissing);

    const approvalRepo1 = new InMemoryApprovalRepository();
    const service1 = new ApprovalService(approvalRepo1);

    const req1 = await approvalRepo1.create({
      draftId: 'drf_reel_missing',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: payloadMissing,
      payloadHash: hashMissing,
      status: 'PENDING',
      reviewerFeedback: null,
      approvedBy: null,
      approvedAt: null,
      expiresAt: null,
    });

    let test1ErrorCaught = false;
    try {
      await service1.submitDecision(
        { approvalId: req1.id, decision: 'APPROVED', expectedPayloadHash: hashMissing, reviewerId: 'reviewer1' },
        humanIdentity
      );
    } catch (err: any) {
      if (err instanceof MediaAssetNotFoundError) {
        test1ErrorCaught = true;
      }
    }

    if (!test1ErrorCaught) {
      throw new Error('Test 1 Failed: Expected MediaAssetNotFoundError when media file is missing from disk');
    }
    const checkReq1 = await approvalRepo1.getById(req1.id);
    if (checkReq1?.status !== 'PENDING') {
      throw new Error(`Test 1 Failed: Approval status was mutated to "${checkReq1?.status}" on verification failure`);
    }
    console.log('  [PASS] 1. Approval rejected with MediaAssetNotFoundError when media file is missing from disk');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 2: Approval Rejection when media file bitstream SHA-256 is modified
    // --------------------------------------------------------------------------
    const tamperedMp4Buf = Buffer.from(validMp4Buf);
    tamperedMp4Buf[tamperedMp4Buf.length - 1] = tamperedMp4Buf[tamperedMp4Buf.length - 1]! ^ 0xff; // flip byte
    const tamperedMp4Path = path.join(tempDir, 'ast_reel_tampered.mp4');
    await fs.writeFile(tamperedMp4Path, tamperedMp4Buf);

    const tamperedAsset: RenderedMediaAsset = {
      ...validMediaAsset,
      assetId: 'ast_reel_tampered',
      filePath: tamperedMp4Path,
      sha256Hash: validSha256, // payload recorded the original hash, but disk has tampered byte
    };

    const payloadTampered = {
      contentId: 'drf_reel_tampered',
      version: 1,
      title: 'Tampered Reel',
      hookText: 'Hook for tampered',
      primaryBody: 'Body for tampered',
      caption: 'Caption',
      callToActionText: '',
      structuredContent: { mediaAsset: tamperedAsset },
      mediaAsset: tamperedAsset,
    };
    const hashTampered = computeCanonicalApprovalHash(payloadTampered);

    const approvalRepo2 = new InMemoryApprovalRepository();
    const service2 = new ApprovalService(approvalRepo2);

    const req2 = await approvalRepo2.create({
      draftId: 'drf_reel_tampered',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: payloadTampered,
      payloadHash: hashTampered,
      status: 'PENDING',
      reviewerFeedback: null,
      approvedBy: null,
      approvedAt: null,
      expiresAt: null,
    });

    let test2ErrorCaught = false;
    try {
      await service2.submitDecision(
        { approvalId: req2.id, decision: 'APPROVED', expectedPayloadHash: hashTampered, reviewerId: 'reviewer1' },
        humanIdentity
      );
    } catch (err: any) {
      if (err instanceof MediaIntegrityCompromisedError) {
        test2ErrorCaught = true;
      }
    }

    if (!test2ErrorCaught) {
      throw new Error('Test 2 Failed: Expected MediaIntegrityCompromisedError when media SHA-256 is modified on disk');
    }
    console.log('  [PASS] 2. Approval rejected with MediaIntegrityCompromisedError on modified bitstream SHA-256');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 3: Approval Rejection when media container is truncated
    // --------------------------------------------------------------------------
    const truncatedMp4Buf = validMp4Buf.subarray(0, 40); // truncated header
    const truncatedMp4Path = path.join(tempDir, 'ast_reel_truncated.mp4');
    await fs.writeFile(truncatedMp4Path, truncatedMp4Buf);
    const truncatedSha256 = crypto.createHash('sha256').update(truncatedMp4Buf).digest('hex');

    const truncatedAsset: RenderedMediaAsset = {
      ...validMediaAsset,
      assetId: 'ast_reel_truncated',
      filePath: truncatedMp4Path,
      sha256Hash: truncatedSha256,
      fileSizeBytes: truncatedMp4Buf.length,
    };

    const payloadTruncated = {
      contentId: 'drf_reel_truncated',
      version: 1,
      title: 'Truncated Reel',
      hookText: 'Hook',
      primaryBody: 'Body',
      caption: 'Caption',
      callToActionText: '',
      structuredContent: { mediaAsset: truncatedAsset },
      mediaAsset: truncatedAsset,
    };
    const hashTruncated = computeCanonicalApprovalHash(payloadTruncated);

    const approvalRepo3 = new InMemoryApprovalRepository();
    const service3 = new ApprovalService(approvalRepo3);

    const req3 = await approvalRepo3.create({
      draftId: 'drf_reel_truncated',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: payloadTruncated,
      payloadHash: hashTruncated,
      status: 'PENDING',
      reviewerFeedback: null,
      approvedBy: null,
      approvedAt: null,
      expiresAt: null,
    });

    let test3ErrorCaught = false;
    try {
      await service3.submitDecision(
        { approvalId: req3.id, decision: 'APPROVED', expectedPayloadHash: hashTruncated, reviewerId: 'reviewer1' },
        humanIdentity
      );
    } catch (err: any) {
      if (err instanceof MediaIntegrityCompromisedError) {
        test3ErrorCaught = true;
      }
    }

    if (!test3ErrorCaught) {
      throw new Error('Test 3 Failed: Expected MediaIntegrityCompromisedError when container is truncated');
    }
    console.log('  [PASS] 3. Approval rejected with MediaIntegrityCompromisedError when MP4 container is truncated');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 4: Approval Success when media asset on disk is verified and intact
    // --------------------------------------------------------------------------
    const payloadValid = {
      contentId: 'drf_reel_valid',
      version: 1,
      title: 'Valid Reel',
      hookText: 'Hook for valid',
      primaryBody: 'Body for valid',
      caption: 'Caption',
      callToActionText: '',
      structuredContent: { mediaAsset: validMediaAsset },
      mediaAsset: validMediaAsset,
    };
    const hashValid = computeCanonicalApprovalHash(payloadValid);

    const approvalRepo4 = new InMemoryApprovalRepository();
    const service4 = new ApprovalService(approvalRepo4);

    const req4 = await approvalRepo4.create({
      draftId: 'drf_reel_valid',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: payloadValid,
      payloadHash: hashValid,
      status: 'PENDING',
      reviewerFeedback: null,
      approvedBy: null,
      approvedAt: null,
      expiresAt: null,
    });

    const approved4 = await service4.submitDecision(
      { approvalId: req4.id, decision: 'APPROVED', expectedPayloadHash: hashValid, reviewerId: 'reviewer1' },
      humanIdentity
    );

    if (approved4.status !== 'APPROVED' || !approved4.approvedAt) {
      throw new Error(`Test 4 Failed: Expected status APPROVED, got ${approved4.status}`);
    }
    const audit4 = await service4.getAuditHistory(req4.id);
    if (audit4.length !== 1 || audit4[0]?.newStatus !== 'APPROVED') {
      throw new Error(`Test 4 Failed: Missing audit entry for approved decision`);
    }
    console.log('  [PASS] 4. Approval succeeded and created audit trail for verified disk media asset');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 5: Rejection decision does not require disk verification
    // --------------------------------------------------------------------------
    const req5 = await approvalRepo1.create({
      draftId: 'drf_reel_reject_missing',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: payloadMissing,
      payloadHash: hashMissing,
      status: 'PENDING',
      reviewerFeedback: null,
      approvedBy: null,
      approvedAt: null,
      expiresAt: null,
    });

    const rejected5 = await service1.submitDecision(
      {
        approvalId: req5.id,
        decision: 'REJECTED',
        expectedPayloadHash: hashMissing,
        reviewerId: 'reviewer1',
        feedback: 'Video missing, rejecting draft',
      },
      humanIdentity
    );

    if (rejected5.status !== 'REJECTED') {
      throw new Error(`Test 5 Failed: Expected status REJECTED, got ${rejected5.status}`);
    }
    console.log('  [PASS] 5. Operator rejection of draft with missing media succeeds without disk errors');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 6: Non-reel drafts without media asset continue to approve cleanly
    // --------------------------------------------------------------------------
    const payloadTextOnly = {
      contentId: 'drf_text_only',
      version: 1,
      title: 'Text Post',
      hookText: 'Text hook',
      primaryBody: 'Text body',
      caption: 'Text caption',
      callToActionText: '',
      structuredContent: {},
    };
    const hashTextOnly = computeCanonicalApprovalHash(payloadTextOnly);

    const approvalRepo6 = new InMemoryApprovalRepository();
    const service6 = new ApprovalService(approvalRepo6);

    const req6 = await approvalRepo6.create({
      draftId: 'drf_text_only',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: payloadTextOnly,
      payloadHash: hashTextOnly,
      status: 'PENDING',
      reviewerFeedback: null,
      approvedBy: null,
      approvedAt: null,
      expiresAt: null,
    });

    const approved6 = await service6.submitDecision(
      { approvalId: req6.id, decision: 'APPROVED', expectedPayloadHash: hashTextOnly, reviewerId: 'reviewer1' },
      humanIdentity
    );

    if (approved6.status !== 'APPROVED') {
      throw new Error(`Test 6 Failed: Text-only draft failed approval`);
    }
    console.log('  [PASS] 6. Text-only draft without media asset approves cleanly');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 7: ExecutionGateway rejects with ApprovalTamperError if media deleted post-approval
    // --------------------------------------------------------------------------
    const approvalRepo7 = new InMemoryApprovalRepository();
    const outboxRepo7 = new InMemoryOutboxRepository();
    const gateway7 = new ExecutionGateway(approvalRepo7, outboxRepo7);

    // Create an approved record referencing a deleted file
    const postDeletedPath = path.join(tempDir, 'ast_reel_deleted_later.mp4');
    await fs.writeFile(postDeletedPath, validMp4Buf);
    const postDeletedAsset: RenderedMediaAsset = {
      ...validMediaAsset,
      assetId: 'ast_reel_deleted_later',
      filePath: postDeletedPath,
    };
    const payload7 = {
      ...payloadValid,
      contentId: 'drf_deleted_later',
      structuredContent: { mediaAsset: postDeletedAsset },
      mediaAsset: postDeletedAsset,
    };
    const hash7 = computeCanonicalApprovalHash(payload7);

    const approvedReq7 = await approvalRepo7.create({
      draftId: 'drf_deleted_later',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: payload7,
      payloadHash: hash7,
      status: 'APPROVED',
      reviewerFeedback: null,
      approvedBy: humanIdentity.subject,
      approvedAt: new Date().toISOString(),
      expiresAt: null,
    });

    // Delete the file post-approval
    await fs.unlink(postDeletedPath);

    let test7ErrorCaught = false;
    try {
      await gateway7.enqueueAction({
        approvalId: approvedReq7.id,
        contentId: 'drf_deleted_later',
        contentVersion: 1,
        actionType: 'PUBLISH_SOCIAL_POST',
        channel: 'INSTAGRAM',
        cycleId: 'cyc_test_01',
      });
    } catch (err: any) {
      if (err instanceof ApprovalTamperError && err.message.includes('attached media asset fails')) {
        test7ErrorCaught = true;
      }
    }

    if (!test7ErrorCaught) {
      throw new Error('Test 7 Failed: Expected ApprovalTamperError when media is deleted post-approval');
    }
    console.log('  [PASS] 7. ExecutionGateway rejected outbox enqueue when media file was deleted post-approval');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 8: ExecutionGateway rejects with ApprovalTamperError if media altered post-approval
    // --------------------------------------------------------------------------
    const postAlteredPath = path.join(tempDir, 'ast_reel_altered_later.mp4');
    await fs.writeFile(postAlteredPath, validMp4Buf);
    const postAlteredAsset: RenderedMediaAsset = {
      ...validMediaAsset,
      assetId: 'ast_reel_altered_later',
      filePath: postAlteredPath,
    };
    const payload8 = {
      ...payloadValid,
      contentId: 'drf_altered_later',
      structuredContent: { mediaAsset: postAlteredAsset },
      mediaAsset: postAlteredAsset,
    };
    const hash8 = computeCanonicalApprovalHash(payload8);

    const approvedReq8 = await approvalRepo7.create({
      draftId: 'drf_altered_later',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: payload8,
      payloadHash: hash8,
      status: 'APPROVED',
      reviewerFeedback: null,
      approvedBy: humanIdentity.subject,
      approvedAt: new Date().toISOString(),
      expiresAt: null,
    });

    // Corrupt one byte in the file post-approval
    const alteredBytes = Buffer.from(validMp4Buf);
    alteredBytes[alteredBytes.length - 2] = alteredBytes[alteredBytes.length - 2]! ^ 0xaa;
    await fs.writeFile(postAlteredPath, alteredBytes);

    let test8ErrorCaught = false;
    try {
      await gateway7.enqueueAction({
        approvalId: approvedReq8.id,
        contentId: 'drf_altered_later',
        contentVersion: 1,
        actionType: 'PUBLISH_SOCIAL_POST',
        channel: 'INSTAGRAM',
        cycleId: 'cyc_test_01',
      });
    } catch (err: any) {
      if (err instanceof ApprovalTamperError && err.message.includes('attached media asset fails')) {
        test8ErrorCaught = true;
      }
    }

    if (!test8ErrorCaught) {
      throw new Error('Test 8 Failed: Expected ApprovalTamperError when media is altered post-approval');
    }
    console.log('  [PASS] 8. ExecutionGateway rejected outbox enqueue when media bitstream was altered post-approval');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 9: Zero outbox events created after verification failure
    // --------------------------------------------------------------------------
    const allEvents7 = await outboxRepo7.list();
    if (allEvents7.length !== 0) {
      throw new Error(`Test 9 Failed: Outbox contains ${allEvents7.length} events after failed verification; expected 0`);
    }
    console.log('  [PASS] 9. Outbox gate strictly created zero events upon media verification failure');
    testsPassed++;

    // --------------------------------------------------------------------------
    // Test 10: ExecutionGateway enqueues successfully when media file is intact
    // --------------------------------------------------------------------------
    const approvedReq10 = await approvalRepo7.create({
      draftId: 'drf_reel_valid',
      actionType: 'PUBLISH_SOCIAL_POST',
      payload: payloadValid,
      payloadHash: hashValid,
      status: 'APPROVED',
      reviewerFeedback: null,
      approvedBy: humanIdentity.subject,
      approvedAt: new Date().toISOString(),
      expiresAt: null,
    });

    const enqueueRes10 = await gateway7.enqueueAction({
      approvalId: approvedReq10.id,
      contentId: 'drf_reel_valid',
      contentVersion: 1,
      actionType: 'PUBLISH_SOCIAL_POST',
      channel: 'INSTAGRAM',
      cycleId: 'cyc_test_10',
    });

    if (!enqueueRes10.enqueued || enqueueRes10.status !== 'PENDING') {
      throw new Error(`Test 10 Failed: Expected enqueued action, got ${JSON.stringify(enqueueRes10)}`);
    }
    const allEvents10 = await outboxRepo7.list();
    if (allEvents10.length !== 1) {
      throw new Error(`Test 10 Failed: Expected exactly 1 outbox event, got ${allEvents10.length}`);
    }
    console.log('  [PASS] 10. ExecutionGateway successfully enqueued verified media action to durable outbox');
    testsPassed++;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }

  return {
    success: true,
    testsPassed,
    totalTests,
  };
}
