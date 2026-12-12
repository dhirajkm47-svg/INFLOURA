import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * Brand Profiles Table
 * Stores persistent brand identity, positioning, voice guidelines, and default markers.
 */
export const brandProfiles = sqliteTable(
  'brand_profiles',
  {
    id: text('id').primaryKey(),
    brandName: text('brand_name').notNull(),
    primaryValueProp: text('primary_value_prop').notNull(),
    tone: text('tone').notNull().default('EMPOWERING_PRACTICAL'),
    targetReadingGradeLevel: integer('target_reading_grade_level').notNull().default(7),
    styleGuidelines: text('style_guidelines').notNull(), // JSON serialized
    forbiddenWords: text('forbidden_words').notNull(), // JSON serialized
    isDefault: integer('is_default').notNull().default(0), // 1 = true, 0 = false
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('brand_profiles_default_idx').on(table.isDefault),
  ]
);

export type BrandProfileRow = typeof brandProfiles.$inferSelect;
export type InsertBrandProfileRow = typeof brandProfiles.$inferInsert;

/**
 * Audience Personas Table
 * Stores structured target audience memory scoped to parent brand.
 */
export const audiencePersonas = sqliteTable(
  'audience_personas',
  {
    id: text('id').primaryKey(),
    brandId: text('brand_id')
      .notNull()
      .references(() => brandProfiles.id, { onDelete: 'cascade' }),
    audienceKey: text('audience_key').notNull(),
    personaName: text('persona_name').notNull(),
    painPoints: text('pain_points').notNull(), // JSON serialized string[]
    primaryGoals: text('primary_goals').notNull(), // JSON serialized string[]
    tonePreference: text('tone_preference').notNull().default('EMPOWERING_PRACTICAL'),
    commonObjections: text('common_objections').notNull(), // JSON serialized string[]
    exclusions: text('exclusions').notNull(), // JSON serialized string[]
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('audience_personas_brand_audience_uniq_idx').on(table.brandId, table.audienceKey),
    index('audience_personas_brand_idx').on(table.brandId),
  ]
);

export type AudiencePersonaRow = typeof audiencePersonas.$inferSelect;
export type InsertAudiencePersonaRow = typeof audiencePersonas.$inferInsert;
