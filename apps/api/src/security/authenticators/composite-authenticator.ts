import type { FastifyRequest } from 'fastify';
import type { IAuthenticator, RequestIdentity } from '../types.js';

/**
 * Composite Authenticator
 * Evaluates multiple authenticators in sequence until one returns an authenticated identity.
 */
export class CompositeAuthenticator implements IAuthenticator {
  public readonly name = 'composite_authenticator';

  constructor(private readonly authenticators: IAuthenticator[]) {}

  async authenticate(request: FastifyRequest): Promise<RequestIdentity | null> {
    for (const authenticator of this.authenticators) {
      const identity = await authenticator.authenticate(request);
      if (identity) {
        return identity;
      }
    }
    return null;
  }
}
