import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { migrateSocialIntegrations } from './migrations/step5d-social-migration.js';
import { SqliteSocialAccountRepository } from './repositories/social-account.repository.js';
import { SqliteCredentialVaultRepository } from './repositories/credential-vault.repository.js';

/**
 * Step 5D Phase 1: Repository, Tenant Isolation & Cascading Test Suite
 * Total: 12 tests
 */
export async function runStep5dPhase1RepositoryTests(): Promise<{
  success: boolean;
  passed: number;
  total: number;
  testsPassed: number;
  totalTests: number;
  details: string[];
}> {
  const details: string[] = [];
  let passed = 0;
  const total = 12;

  function setupTestHarness(): {
    db: Database.Database;
    accountRepo: SqliteSocialAccountRepository;
    vaultRepo: SqliteCredentialVaultRepository;
  } {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    migrateSocialIntegrations(db);

    const accountRepo = new SqliteSocialAccountRepository(db);
    const vaultRepo = new SqliteCredentialVaultRepository(db);

    return { db, accountRepo, vaultRepo };
  }

  // =========================================================================
  // Test 1: Account CRUD Lifecycle
  // =========================================================================
  {
    const { db, accountRepo } = setupTestHarness();

    const created = await accountRepo.createAccount({
      workspaceId: 'ws_crud',
      provider: 'YOUTUBE',
      providerAccountId: 'yt_crud_1',
      displayName: 'Original Display',
      status: 'ACTIVE',
    });

    assert.ok(created.id.startsWith('soc_'), 'Generated ID must have soc_ prefix');
    assert.strictEqual(created.displayName, 'Original Display');
    assert.strictEqual(created.status, 'ACTIVE');

    const retrieved = await accountRepo.getById(created.id, 'ws_crud');
    assert.ok(retrieved);
    assert.strictEqual(retrieved.id, created.id);

    const updated = await accountRepo.updateAccount(created.id, 'ws_crud', {
      displayName: 'Renamed Channel',
      status: 'SUSPENDED',
    });
    assert.strictEqual(updated.displayName, 'Renamed Channel');
    assert.strictEqual(updated.status, 'SUSPENDED');

    const list = await accountRepo.listByWorkspace('ws_crud');
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0]!.displayName, 'Renamed Channel');

    const deleted = await accountRepo.deleteAccount(created.id, 'ws_crud');
    assert.strictEqual(deleted, true);

    const postDelete = await accountRepo.getById(created.id, 'ws_crud');
    assert.strictEqual(postDelete, null);

    db.close();
    passed++;
    details.push('Test 1 Passed: Social account CRUD operations succeed.');
  }

  // =========================================================================
  // Test 2: Tenant Isolation (Accounts)
  // =========================================================================
  {
    const { db, accountRepo } = setupTestHarness();

    const accA = await accountRepo.createAccount({
      workspaceId: 'ws_tenant_A',
      provider: 'LINKEDIN',
      providerAccountId: 'li_tenant_1',
      displayName: 'Account A',
    });

    // Workspace B cannot get by ID
    const crossGet = await accountRepo.getById(accA.id, 'ws_tenant_B');
    assert.strictEqual(crossGet, null, 'Workspace B must not be able to retrieve Workspace A account');

    // Workspace B cannot get by provider account ID
    const crossGetByProvider = await accountRepo.getByProviderAccountId(
      'LINKEDIN',
      'li_tenant_1',
      'ws_tenant_B'
    );
    assert.strictEqual(
      crossGetByProvider,
      null,
      'Workspace B must not retrieve Workspace A account by provider account ID'
    );

    // Workspace B list must be empty
    const listB = await accountRepo.listByWorkspace('ws_tenant_B');
    assert.strictEqual(listB.length, 0, 'Workspace B list query must be completely empty');

    // Workspace B cannot update Workspace A account
    await assert.rejects(
      async () => {
        await accountRepo.updateAccount(accA.id, 'ws_tenant_B', { displayName: 'Hacked' });
      },
      /Social account not found/,
      'Workspace B must not be able to update Workspace A account'
    );

    // Workspace B cannot delete Workspace A account
    const deleteAttempt = await accountRepo.deleteAccount(accA.id, 'ws_tenant_B');
    assert.strictEqual(deleteAttempt, false, 'Workspace B deletion attempt must affect zero rows');

    db.close();
    passed++;
    details.push('Test 2 Passed: Strict tenant isolation enforced for accounts across workspaces.');
  }

  // =========================================================================
  // Test 3: Duplicate Account Prevention in Same Workspace
  // =========================================================================
  {
    const { db, accountRepo } = setupTestHarness();

    await accountRepo.createAccount({
      workspaceId: 'ws_dup',
      provider: 'YOUTUBE',
      providerAccountId: 'yt_duplicate_target',
      displayName: 'First Creation',
    });

    await assert.rejects(
      async () => {
        await accountRepo.createAccount({
          workspaceId: 'ws_dup',
          provider: 'YOUTUBE',
          providerAccountId: 'yt_duplicate_target',
          displayName: 'Second Creation',
        });
      },
      /UNIQUE constraint failed/,
      'Creating duplicate provider account in same workspace must throw unique constraint failure'
    );

    db.close();
    passed++;
    details.push('Test 3 Passed: Duplicate accounts in same workspace are prevented by unique constraint.');
  }

  // =========================================================================
  // Test 4: Credential Insertion & Retrieval
  // =========================================================================
  {
    const { db, accountRepo, vaultRepo } = setupTestHarness();

    const acc = await accountRepo.createAccount({
      workspaceId: 'ws_cred_test',
      provider: 'YOUTUBE',
      providerAccountId: 'yt_cred_1',
      displayName: 'Channel for Creds',
    });

    const cred = await vaultRepo.insertCredential({
      socialAccountId: acc.id,
      workspaceId: 'ws_cred_test',
      keyVersion: 1,
      encryptedAccessToken: 'cipher_access_abc123',
      accessTokenIv: 'iv_access_456',
      accessTokenTag: 'tag_access_789',
      encryptedRefreshToken: 'cipher_refresh_xyz',
      refreshTokenIv: 'iv_refresh_xyz',
      refreshTokenTag: 'tag_refresh_xyz',
      tokenExpiresAt: '2026-11-25T12:00:00.000Z',
      status: 'ACTIVE',
    });

    assert.ok(cred.id.startsWith('crd_'), 'Credential ID must start with crd_');
    assert.strictEqual(cred.version, 1, 'Initial credential version must be 1');
    assert.strictEqual(cred.leaseEpoch, 0, 'Initial lease epoch must be 0');
    assert.strictEqual(cred.status, 'ACTIVE');

    const byAcc = await vaultRepo.getBySocialAccountId(acc.id, 'ws_cred_test');
    assert.ok(byAcc);
    assert.strictEqual(byAcc.id, cred.id);
    assert.strictEqual(byAcc.encryptedAccessToken, 'cipher_access_abc123');

    const byId = await vaultRepo.getById(cred.id, 'ws_cred_test');
    assert.ok(byId);
    assert.strictEqual(byId.id, cred.id);

    db.close();
    passed++;
    details.push('Test 4 Passed: Credential insertion and retrieval by account ID succeed.');
  }

  // =========================================================================
  // Test 5: Tenant Isolation (Credentials)
  // =========================================================================
  {
    const { db, accountRepo, vaultRepo } = setupTestHarness();

    const acc = await accountRepo.createAccount({
      workspaceId: 'ws_cred_isolated_A',
      provider: 'LINKEDIN',
      providerAccountId: 'li_cred_iso',
      displayName: 'LinkedIn Iso',
    });

    const cred = await vaultRepo.insertCredential({
      socialAccountId: acc.id,
      workspaceId: 'ws_cred_isolated_A',
      encryptedAccessToken: 'cipher_A',
      accessTokenIv: 'iv_A',
      accessTokenTag: 'tag_A',
      tokenExpiresAt: '2026-11-25T12:00:00.000Z',
    });

    // Workspace B cannot get by ID
    const crossGet = await vaultRepo.getById(cred.id, 'ws_cred_isolated_B');
    assert.strictEqual(crossGet, null, 'Workspace B cannot retrieve credentials of Workspace A');

    // Workspace B cannot get by account ID
    const crossGetByAcc = await vaultRepo.getBySocialAccountId(acc.id, 'ws_cred_isolated_B');
    assert.strictEqual(crossGetByAcc, null, 'Workspace B cannot retrieve credentials by account ID');

    // Workspace B cannot delete
    const crossDelete = await vaultRepo.deleteCredential(cred.id, 'ws_cred_isolated_B');
    assert.strictEqual(crossDelete, false, 'Workspace B delete must affect 0 rows');

    // Workspace B cannot update status
    const crossUpdate = await vaultRepo.updateStatus(cred.id, 'ws_cred_isolated_B', 'REVOKED', 1);
    assert.strictEqual(crossUpdate, false, 'Workspace B status update must affect 0 rows');

    db.close();
    passed++;
    details.push('Test 5 Passed: Credential access and mutations strictly scoped to tenant workspace.');
  }

  // =========================================================================
  // Test 6: Optimistic Version CAS Update Success
  // =========================================================================
  {
    const { db, accountRepo, vaultRepo } = setupTestHarness();

    const acc = await accountRepo.createAccount({
      workspaceId: 'ws_cas',
      provider: 'YOUTUBE',
      providerAccountId: 'yt_cas_1',
      displayName: 'CAS Channel',
    });

    const cred = await vaultRepo.insertCredential({
      socialAccountId: acc.id,
      workspaceId: 'ws_cas',
      encryptedAccessToken: 'tok',
      accessTokenIv: 'iv',
      accessTokenTag: 'tag',
      tokenExpiresAt: '2026-11-25T12:00:00.000Z',
    });

    assert.strictEqual(cred.version, 1);

    // Matching version update
    const updated = await vaultRepo.updateStatus(cred.id, 'ws_cas', 'REFRESHING', 1);
    assert.strictEqual(updated, true, 'updateStatus must succeed when expectedVersion matches');

    const afterUpdate = await vaultRepo.getById(cred.id, 'ws_cas');
    assert.ok(afterUpdate);
    assert.strictEqual(afterUpdate.status, 'REFRESHING');
    assert.strictEqual(afterUpdate.version, 2, 'Version must be incremented to 2');

    db.close();
    passed++;
    details.push('Test 6 Passed: Optimistic concurrency CAS updates status and increments version.');
  }

  // =========================================================================
  // Test 7: CAS Mismatch Rejection
  // =========================================================================
  {
    const { db, accountRepo, vaultRepo } = setupTestHarness();

    const acc = await accountRepo.createAccount({
      workspaceId: 'ws_cas_mismatch',
      provider: 'YOUTUBE',
      providerAccountId: 'yt_mismatch_1',
      displayName: 'CAS Mismatch',
    });

    const cred = await vaultRepo.insertCredential({
      socialAccountId: acc.id,
      workspaceId: 'ws_cas_mismatch',
      encryptedAccessToken: 'tok',
      accessTokenIv: 'iv',
      accessTokenTag: 'tag',
      tokenExpiresAt: '2026-11-25T12:00:00.000Z',
    });

    // Provide stale expectedVersion (999 instead of 1)
    const result = await vaultRepo.updateStatus(cred.id, 'ws_cas_mismatch', 'REVOKED', 999);
    assert.strictEqual(result, false, 'updateStatus must return false on version mismatch');

    const postAttempt = await vaultRepo.getById(cred.id, 'ws_cas_mismatch');
    assert.ok(postAttempt);
    assert.strictEqual(postAttempt.status, 'ACTIVE', 'Status must remain unmodified');
    assert.strictEqual(postAttempt.version, 1, 'Version must remain unmodified');

    db.close();
    passed++;
    details.push('Test 7 Passed: Stale expectedVersion rejected by CAS condition without mutating row.');
  }

  // =========================================================================
  // Test 8: Cascading Credential Deletion
  // =========================================================================
  {
    const { db, accountRepo, vaultRepo } = setupTestHarness();

    const acc = await accountRepo.createAccount({
      workspaceId: 'ws_cascade',
      provider: 'LINKEDIN',
      providerAccountId: 'li_cascade_1',
      displayName: 'Cascade Test',
    });

    const cred = await vaultRepo.insertCredential({
      socialAccountId: acc.id,
      workspaceId: 'ws_cascade',
      encryptedAccessToken: 'tok',
      accessTokenIv: 'iv',
      accessTokenTag: 'tag',
      tokenExpiresAt: '2026-11-25T12:00:00.000Z',
    });

    // Delete social account
    const deletedAcc = await accountRepo.deleteAccount(acc.id, 'ws_cascade');
    assert.strictEqual(deletedAcc, true);

    // Associated credential must be automatically cascade-deleted by SQLite foreign key
    const orphanedCred = await vaultRepo.getById(cred.id, 'ws_cascade');
    assert.strictEqual(orphanedCred, null, 'Credential record must be cascade-deleted with parent account');

    db.close();
    passed++;
    details.push('Test 8 Passed: Deleting parent social account cascades to remove credential.');
  }

  // =========================================================================
  // Test 9: Permanent Audit Retention (No Cascade Delete on Reconciliations)
  // =========================================================================
  {
    const { db, accountRepo, vaultRepo } = setupTestHarness();

    const acc = await accountRepo.createAccount({
      workspaceId: 'ws_audit_retention',
      provider: 'YOUTUBE',
      providerAccountId: 'yt_audit_1',
      displayName: 'Audit Channel',
    });

    const cred = await vaultRepo.insertCredential({
      socialAccountId: acc.id,
      workspaceId: 'ws_audit_retention',
      encryptedAccessToken: 'tok',
      accessTokenIv: 'iv',
      accessTokenTag: 'tag',
      tokenExpiresAt: '2026-11-25T12:00:00.000Z',
    });

    // Inscribe audit record
    const rec = await vaultRepo.inscribeRevocationReconciliation({
      credentialId: cred.id,
      workspaceId: 'ws_audit_retention',
      targetVersion: 1,
      actualVersion: 1,
      outcome: 'REVOCATION_COMPLETED',
      actorType: 'SYSTEM',
      actorId: 'SYSTEM:worker:revocation_daemon',
      details: { reason: 'Test audit durability' },
    });
    assert.ok(rec.id.startsWith('rec_'));

    // Purge the credential
    const credDeleted = await vaultRepo.deleteCredential(cred.id, 'ws_audit_retention');
    assert.strictEqual(credDeleted, true);

    // Audit reconciliations must remain completely intact (survive credential purge)
    const reconciliations = await vaultRepo.listRevocationReconciliations(
      'ws_audit_retention',
      cred.id
    );
    assert.strictEqual(reconciliations.length, 1, 'Reconciliation audit trail must survive credential purge');
    assert.strictEqual(reconciliations[0]!.id, rec.id);

    db.close();
    passed++;
    details.push('Test 9 Passed: Revocation reconciliations survive credential deletion (no cascade).');
  }

  // =========================================================================
  // Test 10: System Actor Reconciliation Inscription
  // =========================================================================
  {
    const { db, vaultRepo } = setupTestHarness();

    const rec = await vaultRepo.inscribeRevocationReconciliation({
      credentialId: 'crd_system_target',
      workspaceId: 'ws_system_actor',
      targetVersion: 2,
      actualVersion: 2,
      outcome: 'REVOCATION_COMPLETED',
      actorType: 'SYSTEM',
      actorId: 'SYSTEM:worker:revocation_daemon',
      details: { daemonInstance: 'node-worker-pod-4', executionLatencyMs: 142 },
    });

    assert.strictEqual(rec.actorType, 'SYSTEM');
    assert.strictEqual(rec.actorId, 'SYSTEM:worker:revocation_daemon');
    assert.strictEqual(rec.outcome, 'REVOCATION_COMPLETED');

    db.close();
    passed++;
    details.push('Test 10 Passed: System actor audit reconciliation inscribed successfully.');
  }

  // =========================================================================
  // Test 11: Human Actor Reconciliation Inscription
  // =========================================================================
  {
    const { db, vaultRepo } = setupTestHarness();

    const rec = await vaultRepo.inscribeRevocationReconciliation({
      credentialId: 'crd_human_target',
      workspaceId: 'ws_human_actor',
      targetVersion: 1,
      actualVersion: 1,
      outcome: 'REVOCATION_COMPLETED',
      actorType: 'HUMAN',
      actorId: 'usr_operator_step5d',
      details: { ip: '192.168.1.100', userAgent: 'InflouraWebConsole/1.0' },
    });

    assert.strictEqual(rec.actorType, 'HUMAN');
    assert.strictEqual(rec.actorId, 'usr_operator_step5d');

    db.close();
    passed++;
    details.push('Test 11 Passed: Human actor audit reconciliation inscribed successfully.');
  }

  // =========================================================================
  // Test 12: Secret-Free Diagnostic Inspection of Details
  // =========================================================================
  {
    const { db, vaultRepo } = setupTestHarness();

    const diagnosticDetails = {
      reconnectAttempts: 3,
      providerHttpStatus: 200,
      sanitizedResponse: 'OK: token_revoked',
      diagnostics: {
        clockDriftMs: 12,
        serverRegion: 'us-east-1',
      },
    };

    const rec = await vaultRepo.inscribeRevocationReconciliation({
      credentialId: 'crd_diag_target',
      workspaceId: 'ws_diag',
      targetVersion: 3,
      actualVersion: 3,
      outcome: 'REVOCATION_SUPERSEDED_BY_RECONNECT',
      actorType: 'SYSTEM',
      actorId: 'SYSTEM:worker:revocation_daemon',
      details: diagnosticDetails,
    });

    assert.deepStrictEqual(rec.details, diagnosticDetails);
    const jsonSerialized = JSON.stringify(rec.details);
    assert.ok(!jsonSerialized.includes('password'), 'Details must be secret-free');
    assert.ok(!jsonSerialized.includes('secret'), 'Details must be secret-free');
    assert.ok(!jsonSerialized.includes('bearer'), 'Details must be secret-free');

    db.close();
    passed++;
    details.push('Test 12 Passed: Diagnostic details verified valid JSON and secret-free.');
  }

  return {
    success: passed === total,
    passed,
    total,
    testsPassed: passed,
    totalTests: total,
    details,
  };
}
