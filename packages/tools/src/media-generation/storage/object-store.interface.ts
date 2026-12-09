/**
 * Provider-neutral media object storage contract for future durable asset & render output persistence.
 * Milestone 2 defines the interface contract only; no external storage provider is implemented.
 */
export interface PutMediaObjectParams {
  objectKey: string;
  body: Buffer | Uint8Array;
  contentType: string;
  metadata?: Record<string, string> | undefined;
}

export interface PutMediaObjectResult {
  objectKey: string;
  sizeBytes: number;
  etag?: string | undefined;
}

export interface GetMediaObjectResult {
  body: Buffer;
  contentType?: string | undefined;
  sizeBytes: number;
}

export interface HeadMediaObjectResult {
  objectKey: string;
  sizeBytes: number;
  contentType?: string | undefined;
  etag?: string | undefined;
}

export interface IMediaObjectStore {
  put(params: PutMediaObjectParams): Promise<PutMediaObjectResult>;
  get(objectKey: string): Promise<GetMediaObjectResult | null>;
  head(objectKey: string): Promise<HeadMediaObjectResult | null>;
  delete(objectKey: string): Promise<boolean>;
  exists(objectKey: string): Promise<boolean>;
}
