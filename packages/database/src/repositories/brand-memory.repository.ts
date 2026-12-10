import type Database from 'better-sqlite3';
import {
  type BrandProfile,
  type AudiencePersona,
  type TargetAudience,
  BrandProfileSchema,
  AudiencePersonaSchema,
} from '@infloura/schemas';
import type { IBrandMemoryRepository } from '../interfaces/brand-memory.interface.js';
import type { DatabaseInstance, InflouraDatabase } from '../client.js';
import {
  BrandNotFoundError,
  CannotDeleteDefaultBrandError,
  AudiencePersonaNotFoundError,
} from '../errors.js';

export class SqliteBrandMemoryRepository implements IBrandMemoryRepository {
  private readonly sqlite: Database.Database;

  constructor(dbOrInstance: InflouraDatabase | DatabaseInstance) {
    if ('sqlite' in dbOrInstance && 'db' in dbOrInstance) {
      this.sqlite = dbOrInstance.sqlite;
    } else {
      this.sqlite = (dbOrInstance as any).$client;
    }
  }

  // ----------------------------------------------------
  // Brand Profile Operations
  // ----------------------------------------------------

  public async getBrandProfile(id: string): Promise<BrandProfile | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM brand_profiles WHERE id = ?')
      .get(id);

    if (!row) return null;
    return this.mapBrandProfileRow(row);
  }

  public async getDefaultBrandProfile(): Promise<BrandProfile | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM brand_profiles WHERE is_default = 1 LIMIT 1')
      .get();

    if (!row) return null;
    return this.mapBrandProfileRow(row);
  }

  public async listBrandProfiles(): Promise<BrandProfile[]> {
    const rows = this.sqlite
      .prepare('SELECT * FROM brand_profiles ORDER BY is_default DESC, brand_name ASC')
      .all();

    return rows.map((r) => this.mapBrandProfileRow(r));
  }

  public async createBrandProfile(profile: BrandProfile): Promise<BrandProfile> {
    const validated = BrandProfileSchema.parse(profile);
    const nowIso = new Date().toISOString();
    const createdAt = validated.createdAt || nowIso;
    const updatedAt = validated.updatedAt || nowIso;

    const stmt = this.sqlite.prepare(`
      INSERT INTO brand_profiles (
        id, brand_name, primary_value_prop, tone, target_reading_grade_level,
        style_guidelines, forbidden_words, is_default, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      validated.id,
      validated.brandName,
      validated.primaryValueProp,
      validated.tone,
      validated.targetReadingGradeLevel,
      JSON.stringify(validated.styleGuidelines),
      JSON.stringify(validated.forbiddenWords),
      validated.isDefault ? 1 : 0,
      createdAt,
      updatedAt
    );

    return (await this.getBrandProfile(validated.id))!;
  }

  public async updateBrandProfile(id: string, updates: Partial<BrandProfile>): Promise<BrandProfile> {
    const existing = await this.getBrandProfile(id);
    if (!existing) {
      throw new BrandNotFoundError(id);
    }

    const merged = BrandProfileSchema.parse({
      ...existing,
      ...updates,
      id: existing.id, // Immutable ID
      updatedAt: updates.updatedAt || new Date().toISOString(),
    });

    const stmt = this.sqlite.prepare(`
      UPDATE brand_profiles SET
        brand_name = ?,
        primary_value_prop = ?,
        tone = ?,
        target_reading_grade_level = ?,
        style_guidelines = ?,
        forbidden_words = ?,
        is_default = ?,
        updated_at = ?
      WHERE id = ?
    `);

    stmt.run(
      merged.brandName,
      merged.primaryValueProp,
      merged.tone,
      merged.targetReadingGradeLevel,
      JSON.stringify(merged.styleGuidelines),
      JSON.stringify(merged.forbiddenWords),
      merged.isDefault ? 1 : 0,
      merged.updatedAt,
      id
    );

    return (await this.getBrandProfile(id))!;
  }

  public async setDefaultBrand(id: string): Promise<BrandProfile> {
    const tx = this.sqlite.transaction(() => {
      const existing = this.sqlite
        .prepare('SELECT id FROM brand_profiles WHERE id = ?')
        .get(id);

      if (!existing) {
        throw new BrandNotFoundError(id);
      }

      const nowIso = new Date().toISOString();
      // Clear previous default
      this.sqlite
        .prepare('UPDATE brand_profiles SET is_default = 0, updated_at = ? WHERE is_default = 1')
        .run(nowIso);

      // Set new default
      this.sqlite
        .prepare('UPDATE brand_profiles SET is_default = 1, updated_at = ? WHERE id = ?')
        .run(nowIso, id);

      const updatedRow = this.sqlite
        .prepare('SELECT * FROM brand_profiles WHERE id = ?')
        .get(id);

      return this.mapBrandProfileRow(updatedRow);
    });

    return tx.immediate();
  }

  public async deleteBrandProfile(id: string): Promise<void> {
    const tx = this.sqlite.transaction(() => {
      const existing = this.sqlite
        .prepare('SELECT is_default FROM brand_profiles WHERE id = ?')
        .get(id) as { is_default: number } | undefined;

      if (!existing) {
        return; // Idempotent no-op
      }

      if (existing.is_default === 1) {
        throw new CannotDeleteDefaultBrandError(id);
      }

      this.sqlite.prepare('DELETE FROM brand_profiles WHERE id = ?').run(id);
    });

    tx.immediate();
  }

  // ----------------------------------------------------
  // Audience Persona Operations
  // ----------------------------------------------------

  public async getAudiencePersona(brandId: string, audienceKey: TargetAudience): Promise<AudiencePersona | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM audience_personas WHERE brand_id = ? AND audience_key = ?')
      .get(brandId, audienceKey);

    if (!row) return null;
    return this.mapAudiencePersonaRow(row);
  }

  public async listAudiencePersonas(brandId: string): Promise<AudiencePersona[]> {
    const rows = this.sqlite
      .prepare('SELECT * FROM audience_personas WHERE brand_id = ? ORDER BY persona_name ASC')
      .all(brandId);

    return rows.map((r) => this.mapAudiencePersonaRow(r));
  }

  public async createAudiencePersona(persona: AudiencePersona): Promise<AudiencePersona> {
    const validated = AudiencePersonaSchema.parse(persona);
    const nowIso = new Date().toISOString();
    const createdAt = validated.createdAt || nowIso;
    const updatedAt = validated.updatedAt || nowIso;

    // Verify parent brand exists
    const brand = this.sqlite.prepare('SELECT id FROM brand_profiles WHERE id = ?').get(validated.brandId);
    if (!brand) {
      throw new BrandNotFoundError(validated.brandId);
    }

    const stmt = this.sqlite.prepare(`
      INSERT INTO audience_personas (
        id, brand_id, audience_key, persona_name, pain_points,
        primary_goals, tone_preference, common_objections, exclusions,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      validated.id,
      validated.brandId,
      validated.audienceKey,
      validated.personaName,
      JSON.stringify(validated.painPoints),
      JSON.stringify(validated.primaryGoals),
      validated.tonePreference,
      JSON.stringify(validated.commonObjections),
      JSON.stringify(validated.exclusions),
      createdAt,
      updatedAt
    );

    return (await this.getAudiencePersona(validated.brandId, validated.audienceKey))!;
  }

  public async updateAudiencePersona(id: string, updates: Partial<AudiencePersona>): Promise<AudiencePersona> {
    const row = this.sqlite.prepare('SELECT * FROM audience_personas WHERE id = ?').get(id);
    if (!row) {
      throw new AudiencePersonaNotFoundError(id);
    }

    const existing = this.mapAudiencePersonaRow(row);
    const merged = AudiencePersonaSchema.parse({
      ...existing,
      ...updates,
      id: existing.id,
      brandId: existing.brandId, // Brand ownership immutable
      updatedAt: updates.updatedAt || new Date().toISOString(),
    });

    const stmt = this.sqlite.prepare(`
      UPDATE audience_personas SET
        audience_key = ?,
        persona_name = ?,
        pain_points = ?,
        primary_goals = ?,
        tone_preference = ?,
        common_objections = ?,
        exclusions = ?,
        updated_at = ?
      WHERE id = ?
    `);

    stmt.run(
      merged.audienceKey,
      merged.personaName,
      JSON.stringify(merged.painPoints),
      JSON.stringify(merged.primaryGoals),
      merged.tonePreference,
      JSON.stringify(merged.commonObjections),
      JSON.stringify(merged.exclusions),
      merged.updatedAt,
      id
    );

    const updatedRow = this.sqlite.prepare('SELECT * FROM audience_personas WHERE id = ?').get(id);
    return this.mapAudiencePersonaRow(updatedRow);
  }

  public async deleteAudiencePersona(id: string): Promise<void> {
    this.sqlite.prepare('DELETE FROM audience_personas WHERE id = ?').run(id);
  }

  // ----------------------------------------------------
  // Row Mapping & Deserialization
  // ----------------------------------------------------

  private mapBrandProfileRow(row: any): BrandProfile {
    const rawStyle = typeof row.style_guidelines === 'string'
      ? JSON.parse(row.style_guidelines)
      : row.style_guidelines || {};
    const rawWords = typeof row.forbidden_words === 'string'
      ? JSON.parse(row.forbidden_words)
      : row.forbidden_words || [];

    const domain = {
      id: row.id,
      brandName: row.brand_name,
      primaryValueProp: row.primary_value_prop,
      tone: row.tone,
      targetReadingGradeLevel: row.target_reading_grade_level,
      styleGuidelines: rawStyle,
      forbiddenWords: rawWords,
      isDefault: row.is_default === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };

    return BrandProfileSchema.parse(domain);
  }

  private mapAudiencePersonaRow(row: any): AudiencePersona {
    const rawPain = typeof row.pain_points === 'string'
      ? JSON.parse(row.pain_points)
      : row.pain_points || [];
    const rawGoals = typeof row.primary_goals === 'string'
      ? JSON.parse(row.primary_goals)
      : row.primary_goals || [];
    const rawObj = typeof row.common_objections === 'string'
      ? JSON.parse(row.common_objections)
      : row.common_objections || [];
    const rawExc = typeof row.exclusions === 'string'
      ? JSON.parse(row.exclusions)
      : row.exclusions || [];

    const domain = {
      id: row.id,
      brandId: row.brand_id,
      audienceKey: row.audience_key,
      personaName: row.persona_name,
      painPoints: rawPain,
      primaryGoals: rawGoals,
      tonePreference: row.tone_preference,
      commonObjections: rawObj,
      exclusions: rawExc,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };

    return AudiencePersonaSchema.parse(domain);
  }
}
