import path from 'node:path';
import { createDatabaseClient, initializeSchema } from '@infloura/database';
import { createApplicationContext } from './app-container.js';

/**
 * INFLOURA STEP 44 — Controlled Local Ollama Rehearsal
 * 
 * Verifies real end-to-end integration:
 * Real Ollama LLM inference -> Output JSON extraction -> Zod schema validation ->
 * Claim & Product Fact validation -> SQLite persistence -> Approval request gating.
 */
async function runStep44Rehearsal() {
  console.log('===============================================================');
  console.log('INFLOURA STEP 44: LOCAL OLLAMA END-TO-END GENERATION REHEARSAL');
  console.log('===============================================================\n');

  // 1. Preflight: Verify Ollama Service & Model Availability
  console.log('[1/6] Preflight Check: Verifying Ollama endpoint & model...');
  const ollamaBaseUrl = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
  const targetModel = process.env.OLLAMA_MODEL || 'llama3.2:latest';

  try {
    const tagsRes = await fetch(`${ollamaBaseUrl}/api/tags`);
    if (!tagsRes.ok) {
      throw new Error(`Ollama service returned HTTP ${tagsRes.status} on /api/tags`);
    }
    const tagsJson = await tagsRes.json() as { models?: Array<{ name: string; model: string }> };
    const availableModels = (tagsJson.models || []).map((m) => m.name);
    console.log(`- Connected to Ollama at ${ollamaBaseUrl}`);
    console.log(`- Available models: ${availableModels.join(', ')}`);

    const hasModel = availableModels.some(
      (m) => m === targetModel || m.startsWith(targetModel.split(':')[0] || '')
    );
    if (!hasModel) {
      throw new Error(`Target model "${targetModel}" is not installed in Ollama. Found: ${availableModels.join(', ')}`);
    }
    console.log(`- Target model "${targetModel}" confirmed available.`);
  } catch (err: any) {
    console.error(`PREFLIGHT FAILED: ${err.message}`);
    process.exit(1);
  }

  // 2. Preflight: Enforce Environment Safety Controls
  console.log('\n[2/6] Enforcing Safety Controls & Providers...');
  process.env.INFLOURA_CONTENT_PROVIDER = 'ollama';
  process.env.OLLAMA_MODEL = targetModel;
  process.env.OLLAMA_BASE_URL = ollamaBaseUrl;
  process.env.INFLOURA_SEARCH_PROVIDER = 'mock';
  process.env.INFLOURA_INSTAFLOW_PROVIDER = 'mock';
  process.env.INSTAGRAM_EXECUTION_ENABLED = 'false';
  process.env.INSTAGRAM_EXECUTION_MODE = 'MOCK';

  console.log(`- INFLOURA_CONTENT_PROVIDER: ${process.env.INFLOURA_CONTENT_PROVIDER}`);
  console.log(`- OLLAMA_MODEL: ${process.env.OLLAMA_MODEL}`);
  console.log(`- INFLOURA_SEARCH_PROVIDER: ${process.env.INFLOURA_SEARCH_PROVIDER} (Mocked Offline Research)`);
  console.log(`- INSTAGRAM_EXECUTION_ENABLED: ${process.env.INSTAGRAM_EXECUTION_ENABLED} (Safety Gate Locked)`);
  console.log(`- INSTAGRAM_EXECUTION_MODE: ${process.env.INSTAGRAM_EXECUTION_MODE}`);

  // 3. Isolated Rehearsal SQLite Database Initialization
  console.log('\n[3/6] Initializing Isolated Rehearsal SQLite Database...');
  const rehearsalDbPath = path.resolve('./.infloura/rehearsal-step44.db');
  process.env.INFLOURA_DB_PATH = rehearsalDbPath;
  console.log(`- Isolated DB Path: ${rehearsalDbPath}`);

  const dbInstance = createDatabaseClient({ dbPath: rehearsalDbPath });
  initializeSchema(dbInstance);
  console.log('- Rehearsal database schema initialized successfully.');

  // 4. Composition Root Resolution
  console.log('\n[4/6] Initializing Universal Application Context...');
  const appContext = createApplicationContext({ dbInstance });
  console.log(`- Content Generation Provider: ${appContext.contentGenerationEngine ? 'OllamaContentGenerationProvider wired' : 'MISSING'}`);
  console.log(`- Web Research Provider: ${appContext.webResearchTool ? 'MockWebResearchProvider wired' : 'MISSING'}`);

  // 5. Execute Controlled Autonomous Cycle
  console.log('\n[5/6] Executing Marketing Cycle with Live Ollama Inference...');
  console.log('Starting pipeline from RESEARCH -> TREND -> OPPORTUNITY -> STRATEGY -> GENERATION -> APPROVAL...');
  const startTime = Date.now();

  let cycleResult;
  try {
    cycleResult = await appContext.orchestrator.startCycle({
      triggerType: 'MANUAL_OPERATOR',
      scope: {
        channel: 'INSTAGRAM',
        targetAudience: 'Creators and digital founders',
      },
    });
  } catch (err: any) {
    console.error(`\nCYCLE EXECUTION FAILED: ${err.message}`);
    if (err.stack) console.error(err.stack);
    process.exit(1);
  }

  const durationMs = Date.now() - startTime;
  console.log(`- Pipeline paused in ${durationMs}ms with state: ${cycleResult.state}`);
  console.log(`- Current Stage: ${cycleResult.currentStage}`);

  // 6. Independent Database Read-Back & Verification
  console.log('\n[6/6] Independently Verifying SQLite Persistence & Safety Gates...');

  // A. Verify Cycle State in SQLite
  const cycleRow = dbInstance.sqlite
    .prepare('SELECT id, state, current_stage, generated_content_draft_ids, approval_request_ids FROM marketing_cycles WHERE id = ?')
    .get(cycleResult.id) as any;

  if (!cycleRow) {
    throw new Error(`Cycle ${cycleResult.id} was not found in marketing_cycles table.`);
  }
  console.log(`✓ Cycle in SQLite: ID=${cycleRow.id}, State=${cycleRow.state}, CurrentStage=${cycleRow.current_stage}`);
  if (cycleRow.state !== 'WAITING_FOR_APPROVAL') {
    throw new Error(`Expected cycle state WAITING_FOR_APPROVAL, got ${cycleRow.state}`);
  }

  // B. Verify Content Draft in SQLite
  const draftRows = dbInstance.sqlite
    .prepare('SELECT id, platform, format, status, hook, body, call_to_action, payload_hash FROM content_drafts')
    .all() as any[];

  if (draftRows.length === 0) {
    throw new Error('No content draft was persisted in content_drafts table.');
  }
  const persistedDraft = draftRows[0];
  console.log(`✓ Persisted Draft in SQLite: ID=${persistedDraft.id}`);
  console.log(`  - Status: ${persistedDraft.status}`);
  console.log(`  - Platform: ${persistedDraft.platform}`);
  console.log(`  - Payload Hash: ${persistedDraft.payload_hash.substring(0, 16)}...`);
  console.log(`  - Body snippet (real Ollama copy): "${persistedDraft.body.replace(/\n+/g, ' ').substring(0, 120)}..."`);

  if (persistedDraft.status !== 'PENDING_APPROVAL') {
    throw new Error(`Expected draft status PENDING_APPROVAL, got ${persistedDraft.status}`);
  }

  // C. Verify Approval Request in SQLite
  const approvalRows = dbInstance.sqlite
    .prepare('SELECT id, draft_id, action_type, status, payload_hash, payload FROM approval_requests')
    .all() as any[];

  if (approvalRows.length === 0) {
    throw new Error('No approval request was persisted in approval_requests table.');
  }
  const persistedApproval = approvalRows[0];
  console.log(`✓ Persisted Approval in SQLite: ID=${persistedApproval.id}`);
  console.log(`  - Status: ${persistedApproval.status}`);
  console.log(`  - Action Type: ${persistedApproval.action_type}`);
  console.log(`  - Bound Draft ID: ${persistedApproval.draft_id}`);
  console.log(`  - Payload Hash Matches Draft: ${persistedApproval.payload_hash === persistedDraft.payload_hash ? 'YES' : 'NO'}`);

  if (persistedApproval.status !== 'PENDING') {
    throw new Error(`Expected approval status PENDING, got ${persistedApproval.status}`);
  }
  if (persistedApproval.payload_hash !== persistedDraft.payload_hash) {
    throw new Error('Approval request payload hash does not match content draft payload hash.');
  }

  // D. Verify Outbox Zero Events (No Outbound Actions)
  const outboxRows = dbInstance.sqlite
    .prepare('SELECT COUNT(*) as count FROM instaflow_outbox_events')
    .get() as any;

  console.log(`✓ Outbox Messages Count: ${outboxRows.count} (Strict Zero Outbound Actions Verified)`);
  if (outboxRows.count !== 0) {
    throw new Error(`Safety violation: Found ${outboxRows.count} messages in outbox before approval!`);
  }

  // E. Verify Stage History in SQLite
  const stageRows = dbInstance.sqlite
    .prepare('SELECT stage_type, status, sequence_order FROM cycle_stages WHERE cycle_id = ? ORDER BY sequence_order ASC')
    .all(cycleResult.id) as any[];

  console.log('\n--- Cycle Stages Execution Summary ---');
  for (const s of stageRows) {
    console.log(`- Stage ${s.sequence_order}: ${s.stage_type.padEnd(22)} -> ${s.status}`);
  }

  // Clean up DB connection
  dbInstance.close();

  console.log('\n===============================================================');
  console.log('REHEARSAL SUCCESSFUL: REAL OLLAMA GENERATION & PERSISTENCE VERIFIED');
  console.log('===============================================================\n');
}

runStep44Rehearsal().catch((err) => {
  console.error('Fatal Rehearsal Error:', err);
  process.exit(1);
});
