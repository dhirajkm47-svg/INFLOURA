import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  BrandProfileSchema,
  BrandVoiceConfigSchema,
  AudiencePersonaSchema,
  STATIC_INSTAFLOW_BRAND_PROFILE,
  DEFAULT_INSTAFLOW_PERSONAS,
  mapBrandProfileToBrandVoice,
} from '@infloura/schemas';
import { createDatabaseClient, initializeSchema, migrateHermesUnit2BrandMemory } from './client.js';
import { SqliteBrandMemoryRepository } from './repositories/brand-memory.repository.js';
import {
  BrandNotFoundError,
  CannotDeleteDefaultBrandError,
  AudiencePersonaNotFoundError,
} from './errors.js';

/**
 * Hermes Unit 2 Database & Memory Repository Verification Suite
 */
export async function runBrandMemoryDatabaseTests(): Promise<{ passed: number; total: number; details: string[] }> {
  const details: string[] = [];
  let passed = 0;
  const total = 8;

  const testDir = path.resolve('./.infloura/test-brand-memory-db');
  if (!fs.existsSync(testDir)) {
    fs.mkdirSync(testDir, { recursive: true });
  }

  const freshDbPath = path.join(testDir, `brand-memory-fresh-${Date.now()}.db`);
  const idempotencyDbPath = path.join(testDir, `brand-memory-idempotency-${Date.now()}.db`);
  const partialDbPath = path.join(testDir, `brand-memory-partial-${Date.now()}.db`);

  try {
    // =========================================================================
    // Test 1: Schema Validation (AC-1)
    // =========================================================================
    {
      // Valid fixtures
      const validProfile = BrandProfileSchema.parse(STATIC_INSTAFLOW_BRAND_PROFILE);
      assert.strictEqual(validProfile.brandName, 'InstaFlow');
      assert.strictEqual(validProfile.isDefault, true);

      const validVoice = BrandVoiceConfigSchema.parse(mapBrandProfileToBrandVoice(validProfile));
      assert.strictEqual(validVoice.tone, 'EMPOWERING_PRACTICAL');

      const validPersona = AudiencePersonaSchema.parse(DEFAULT_INSTAFLOW_PERSONAS[0]);
      assert.strictEqual(validPersona.audienceKey, 'CREATORS');

      // Invalid Tone enum
      assert.throws(() => {
        BrandProfileSchema.parse({
          ...STATIC_INSTAFLOW_BRAND_PROFILE,
          tone: 'HYPER_AGGRESSIVE_SALES',
        });
      }, /Invalid enum value/i);

      // Invalid Grade Level (< 4 or > 14)
      assert.throws(() => {
        BrandProfileSchema.parse({
          ...STATIC_INSTAFLOW_BRAND_PROFILE,
          targetReadingGradeLevel: 2,
        });
      });
      assert.throws(() => {
        BrandProfileSchema.parse({
          ...STATIC_INSTAFLOW_BRAND_PROFILE,
          targetReadingGradeLevel: 16,
        });
      });

      // Empty brandName
      assert.throws(() => {
        BrandProfileSchema.parse({
          ...STATIC_INSTAFLOW_BRAND_PROFILE,
          brandName: '   ',
        });
      });

      // Invalid Audience Key enum
      assert.throws(() => {
        AudiencePersonaSchema.parse({
          ...DEFAULT_INSTAFLOW_PERSONAS[0],
          audienceKey: 'GAMERS_AND_STREAMERS',
        });
      });

      passed++;
      details.push('Test 1 Passed: BrandProfile, BrandVoiceConfig & AudiencePersona schema validation (AC-1)');
    }

    // =========================================================================
    // Test 2: Migration Lifecycle & Idempotency (AC-2)
    // =========================================================================
    {
      const client = createDatabaseClient({ dbPath: freshDbPath, wal: true });
      initializeSchema(client);

      const repo = new SqliteBrandMemoryRepository(client);

      // Verify default brand seeded
      const defaultBrand = await repo.getDefaultBrandProfile();
      assert.ok(defaultBrand, 'Default brand must be seeded');
      assert.strictEqual(defaultBrand.id, 'brand_instaflow_default');
      assert.strictEqual(defaultBrand.brandName, 'InstaFlow');
      assert.strictEqual(defaultBrand.isDefault, true);

      // Verify 6 default personas seeded
      const personas = await repo.listAudiencePersonas(defaultBrand.id);
      assert.strictEqual(personas.length, 6, 'Must seed exactly 6 default personas');

      const audiences = personas.map((p) => p.audienceKey).sort();
      assert.deepStrictEqual(
        audiences,
        [
          'COACHES_CONSULTANTS',
          'CREATORS',
          'GROWTH_MARKETERS',
          'MARKETING_AGENCIES',
          'SERVICE_PROVIDERS',
          'SMALL_BUSINESSES',
        ].sort()
      );

      // Re-run migration multiple times to test idempotency
      migrateHermesUnit2BrandMemory(client.sqlite);
      migrateHermesUnit2BrandMemory(client.sqlite);

      const brandsAfter = await repo.listBrandProfiles();
      assert.strictEqual(brandsAfter.length, 1, 'Idempotent migration must not create duplicate brands');

      const personasAfter = await repo.listAudiencePersonas(defaultBrand.id);
      assert.strictEqual(personasAfter.length, 6, 'Idempotent migration must not create duplicate personas');

      client.close();
      passed++;
      details.push('Test 2 Passed: Migration lifecycle & idempotency with default seed (AC-2)');
    }

    // =========================================================================
    // Test 3: Default Uniqueness Invariant (AC-3)
    // =========================================================================
    {
      const client = createDatabaseClient({ dbPath: idempotencyDbPath, wal: true });
      initializeSchema(client);

      // Attempt direct SQL insertion of a second default brand
      assert.throws(() => {
        client.sqlite.prepare(`
          INSERT INTO brand_profiles (id, brand_name, primary_value_prop, tone, target_reading_grade_level, style_guidelines, forbidden_words, is_default, created_at, updated_at)
          VALUES ('brand_duplicate_default', 'Duplicate Default', 'Value Prop', 'EMPOWERING_PRACTICAL', 7, '{}', '[]', 1, '2026-01-01', '2026-01-01')
        `).run();
      }, (err: any) => {
        return err.code === 'SQLITE_CONSTRAINT_UNIQUE' || String(err).includes('UNIQUE constraint failed');
      });

      client.close();
      passed++;
      details.push('Test 3 Passed: Partial unique index prevents duplicate default brands (AC-3)');
    }

    // =========================================================================
    // Test 4: Atomic Default Replacement (AC-4)
    // =========================================================================
    {
      const client = createDatabaseClient({ dbPath: freshDbPath, wal: true });
      const repo = new SqliteBrandMemoryRepository(client);

      // Create a second brand
      await repo.createBrandProfile({
        id: 'brand_custom_alpha',
        brandName: 'Alpha Brand',
        primaryValueProp: 'Alpha Value Prop',
        tone: 'AUTHORITATIVE_EDUCATIONAL',
        targetReadingGradeLevel: 8,
        styleGuidelines: {
          useShortParagraphs: true,
          avoidFluffAndBuzzwords: true,
          leadWithProblemOrInsight: true,
          emphasizeTimeSavingsAndSpeed: false,
        },
        forbiddenWords: ['super', 'duper'],
        isDefault: false,
      });

      // Atomically switch default
      await repo.setDefaultBrand('brand_custom_alpha');

      const newDefault = await repo.getDefaultBrandProfile();
      assert.ok(newDefault);
      assert.strictEqual(newDefault.id, 'brand_custom_alpha');
      assert.strictEqual(newDefault.isDefault, true);

      const oldDefault = await repo.getBrandProfile('brand_instaflow_default');
      assert.ok(oldDefault);
      assert.strictEqual(oldDefault.isDefault, false);

      // Switching to non-existent brand must fail and rollback
      await assert.rejects(
        async () => {
          await repo.setDefaultBrand('brand_does_not_exist');
        },
        BrandNotFoundError
      );

      // Assert rollback: brand_custom_alpha remains default
      const currentDefault = await repo.getDefaultBrandProfile();
      assert.strictEqual(currentDefault?.id, 'brand_custom_alpha');

      client.close();
      passed++;
      details.push('Test 4 Passed: Transactional atomic default brand replacement and rollback (AC-4)');
    }

    // =========================================================================
    // Test 5: Default Deletion Prevention (AC-5)
    // =========================================================================
    {
      const client = createDatabaseClient({ dbPath: freshDbPath, wal: true });
      const repo = new SqliteBrandMemoryRepository(client);

      // brand_custom_alpha is currently default; attempting to delete it must throw CannotDeleteDefaultBrandError
      await assert.rejects(
        async () => {
          await repo.deleteBrandProfile('brand_custom_alpha');
        },
        CannotDeleteDefaultBrandError
      );

      // Record must still exist
      const check = await repo.getBrandProfile('brand_custom_alpha');
      assert.ok(check, 'Default brand must not be deleted');

      client.close();
      passed++;
      details.push('Test 5 Passed: Default brand deletion guard (AC-5)');
    }

    // =========================================================================
    // Test 6: Foreign-Key Cascade (AC-6)
    // =========================================================================
    {
      const client = createDatabaseClient({ dbPath: freshDbPath, wal: true });
      const repo = new SqliteBrandMemoryRepository(client);

      // Create a non-default brand with personas
      await repo.createBrandProfile({
        id: 'brand_ephemeral',
        brandName: 'Ephemeral Brand',
        primaryValueProp: 'Ephemeral Prop',
        tone: 'CONVERSATIONAL_DIRECT',
        targetReadingGradeLevel: 6,
        styleGuidelines: {
          useShortParagraphs: true,
          avoidFluffAndBuzzwords: false,
          leadWithProblemOrInsight: false,
          emphasizeTimeSavingsAndSpeed: true,
        },
        forbiddenWords: [],
        isDefault: false,
      });

      await repo.createAudiencePersona({
        id: 'persona_eph_1',
        brandId: 'brand_ephemeral',
        audienceKey: 'CREATORS',
        personaName: 'Ephemeral Creator',
        painPoints: ['Lack of reach'],
        primaryGoals: ['Grow subscribers'],
        tonePreference: 'CONVERSATIONAL_DIRECT',
        commonObjections: [],
        exclusions: ['scam'],
      });

      await repo.createAudiencePersona({
        id: 'persona_eph_2',
        brandId: 'brand_ephemeral',
        audienceKey: 'GROWTH_MARKETERS',
        personaName: 'Ephemeral Marketer',
        painPoints: ['High CPA'],
        primaryGoals: ['Lower CAC'],
        tonePreference: 'CONVERSATIONAL_DIRECT',
        commonObjections: [],
        exclusions: ['guaranteed'],
      });

      const personasBefore = await repo.listAudiencePersonas('brand_ephemeral');
      assert.strictEqual(personasBefore.length, 2);

      // Delete non-default brand
      await repo.deleteBrandProfile('brand_ephemeral');

      // Verify brand is gone
      const brandCheck = await repo.getBrandProfile('brand_ephemeral');
      assert.strictEqual(brandCheck, null);

      // Verify personas were cascaded via ON DELETE CASCADE
      const personasAfter = await repo.listAudiencePersonas('brand_ephemeral');
      assert.strictEqual(personasAfter.length, 0);

      client.close();
      passed++;
      details.push('Test 6 Passed: Foreign-key cascade deletion of associated personas (AC-6)');
    }

    // =========================================================================
    // Test 7: Partial-Seed Recovery (AC-7)
    // =========================================================================
    {
      const client = createDatabaseClient({ dbPath: partialDbPath, wal: true });
      initializeSchema(client);

      // Artificially delete 4 of the 6 personas
      client.sqlite.prepare(`
        DELETE FROM audience_personas
        WHERE audience_key IN ('MARKETING_AGENCIES', 'SMALL_BUSINESSES', 'SERVICE_PROVIDERS', 'GROWTH_MARKETERS')
      `).run();

      const personasRemaining = client.sqlite.prepare(`
        SELECT COUNT(*) as count FROM audience_personas
      `).get() as { count: number };
      assert.strictEqual(personasRemaining.count, 2, 'Only 2 personas should remain before recovery');

      // Re-run migration
      migrateHermesUnit2BrandMemory(client.sqlite);

      const personasRecovered = client.sqlite.prepare(`
        SELECT COUNT(*) as count FROM audience_personas
      `).get() as { count: number };
      assert.strictEqual(personasRecovered.count, 6, 'All 6 personas must be restored after recovery migration');

      client.close();
      passed++;
      details.push('Test 7 Passed: Partial-seed recovery restores missing personas idempotently (AC-7)');
    }

    // =========================================================================
    // Test 8: Repository CRUD Operations & Updates
    // =========================================================================
    {
      const client = createDatabaseClient({ dbPath: freshDbPath, wal: true });
      const repo = new SqliteBrandMemoryRepository(client);

      // Switch default back to InstaFlow for future operations
      await repo.setDefaultBrand('brand_instaflow_default');

      // Update brand profile
      const updatedBrand = await repo.updateBrandProfile('brand_instaflow_default', {
        primaryValueProp: 'Updated Instagram DM Funnels & Lead Gen',
        targetReadingGradeLevel: 8,
      });
      assert.strictEqual(updatedBrand.primaryValueProp, 'Updated Instagram DM Funnels & Lead Gen');
      assert.strictEqual(updatedBrand.targetReadingGradeLevel, 8);

      // Update persona
      const creatorsPersona = await repo.getAudiencePersona('brand_instaflow_default', 'CREATORS');
      assert.ok(creatorsPersona);

      const updatedPersona = await repo.updateAudiencePersona(creatorsPersona.id, {
        exclusions: ['growth hack', 'secret formula'],
      });
      assert.deepStrictEqual(updatedPersona.exclusions, ['growth hack', 'secret formula']);

      // Attempt to update non-existent persona
      await assert.rejects(
        async () => {
          await repo.updateAudiencePersona('non_existent_persona_id', { personaName: 'Ghost' });
        },
        AudiencePersonaNotFoundError
      );

      client.close();
      passed++;
      details.push('Test 8 Passed: Full repository CRUD and persona updates');
    }
  } finally {
    // Cleanup temporary test databases
    try {
      if (fs.existsSync(freshDbPath)) fs.unlinkSync(freshDbPath);
      if (fs.existsSync(idempotencyDbPath)) fs.unlinkSync(idempotencyDbPath);
      if (fs.existsSync(partialDbPath)) fs.unlinkSync(partialDbPath);
    } catch {
      // Ignore cleanup locks
    }
  }

  return {
    passed,
    total,
    details,
  };
}

// Standalone execution entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve('./packages/database/src/test-brand-memory.ts')) {
  runBrandMemoryDatabaseTests()
    .then((result) => {
      console.log(`Brand Memory Database Tests: ${result.passed}/${result.total} PASSED`);
      result.details.forEach((d) => console.log(`  ✓ ${d}`));
      if (result.passed !== result.total) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error('Brand Memory Database Tests FAILED:', err);
      process.exit(1);
    });
}
