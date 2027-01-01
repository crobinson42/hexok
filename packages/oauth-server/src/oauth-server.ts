import { Port } from 'hexok';

/** Who a token acts for, and what they let its app do. */
export interface AccessToken {
  readonly userId: string;
  readonly accountId?: string;
  readonly scopes: readonly string[];
  readonly clientId: string;
  readonly connectionId: string;
  readonly expiresAt: Date;
}

/** The OAuth server outside apps connect through, and the check of the tokens it issued. */
export abstract class OAuthServer extends Port('OAuthServer') {
  /**
   * Answers the OAuth server's own addresses, and null for any other, so the
   * app can go on with its own routes. `clientIp` is the caller's address as
   * the app's trusted proxy reports it. Calls are limited by it.
   */
  abstract fetch(
    request: Request,
    network: { readonly clientIp: string | undefined },
  ): Promise<Response | null>;
  /** Who the token acts for, or null when it does not work now. Asked afresh on every call. */
  abstract verify(token: string): Promise<AccessToken | null>;
}
