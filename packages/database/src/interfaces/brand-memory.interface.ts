import type { BrandProfile, AudiencePersona, TargetAudience } from '@infloura/schemas';

/**
 * Interface for Brand & Audience Memory Repository.
 * Encapsulates persistent brand profiles, audience personas, and default brand resolution.
 */
export interface IBrandMemoryRepository {
  /**
   * Retrieves a brand profile by its primary key ID.
   */
  getBrandProfile(id: string): Promise<BrandProfile | null>;

  /**
   * Retrieves the active default brand profile.
   */
  getDefaultBrandProfile(): Promise<BrandProfile | null>;

  /**
   * Lists all registered brand profiles.
   */
  listBrandProfiles(): Promise<BrandProfile[]>;

  /**
   * Persists a new brand profile.
   */
  createBrandProfile(profile: BrandProfile): Promise<BrandProfile>;

  /**
   * Updates an existing brand profile.
   */
  updateBrandProfile(id: string, updates: Partial<BrandProfile>): Promise<BrandProfile>;

  /**
   * Atomically sets target brand as the default, clearing previous default flag.
   */
  setDefaultBrand(id: string): Promise<BrandProfile>;

  /**
   * Deletes a brand profile. Throws CannotDeleteDefaultBrandError if brand is active default.
   */
  deleteBrandProfile(id: string): Promise<void>;

  /**
   * Retrieves an audience persona scoped by brand ID and target audience key.
   */
  getAudiencePersona(brandId: string, audienceKey: TargetAudience): Promise<AudiencePersona | null>;

  /**
   * Lists all audience personas associated with a given brand.
   */
  listAudiencePersonas(brandId: string): Promise<AudiencePersona[]>;

  /**
   * Persists a new audience persona.
   */
  createAudiencePersona(persona: AudiencePersona): Promise<AudiencePersona>;

  /**
   * Updates an existing audience persona.
   */
  updateAudiencePersona(id: string, updates: Partial<AudiencePersona>): Promise<AudiencePersona>;

  /**
   * Deletes an audience persona by ID.
   */
  deleteAudiencePersona(id: string): Promise<void>;
}
