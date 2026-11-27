/**
 * Google sign-in (OAuth 2.0 authorization code flow with PKCE).
 *
 *  /api/auth/google/start     -> state + PKCE verifier in a signed, httpOnly,
 *                                10-minute cookie; redirect to Google
 *  /api/auth/google/callback  -> check state, exchange the code server-side,
 *                                verify the ID token with Google (audience,
 *                                verified email, expiry)
 *     known Google account or matching verified email -> session, back to the game
 *     new player -> signed "pending" cookie, back to the game to finish signup
 *  /api/auth/google/complete  -> display name + 18+ + Terms (the same evidence as
 *                                email signup), then the account and session
 *
 * Only enabled when GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and PUBLIC_BASE_URL are set.
 */
import { createHash, randomBytes } from 'node:crypto';

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string;
}

/** Exchanges an authorization code for a verified identity. Injectable for tests. */
export type GoogleExchanger = (code: string, verifier: string) => Promise<GoogleIdentity>;

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function authorizeUrl(cfg: GoogleConfig, state: string, challenge: string): string {
  const q = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q.toString()}`;
}

/** Real exchanger: token endpoint, then Google's tokeninfo to validate the ID token. */
export function googleExchanger(cfg: GoogleConfig): GoogleExchanger {
  return async (code, verifier) => {
    const tok = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        redirect_uri: cfg.redirectUri,
        grant_type: 'authorization_code',
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!tok.ok) throw new Error(`google token exchange failed: ${tok.status}`);
    const { id_token: idToken } = (await tok.json()) as { id_token?: string };
    if (!idToken) throw new Error('google: no id_token');
    const info = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
      {
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!info.ok) throw new Error(`google tokeninfo failed: ${info.status}`);
    const c = (await info.json()) as Record<string, string>;
    if (c['aud'] !== cfg.clientId) throw new Error('google: wrong audience');
    if (!['accounts.google.com', 'https://accounts.google.com'].includes(c['iss'] ?? ''))
      throw new Error('google: wrong issuer');
    if (c['email_verified'] !== 'true') throw new Error('google: email not verified');
    if (Number(c['exp']) * 1000 < Date.now()) throw new Error('google: token expired');
    if (!c['sub'] || !c['email']) throw new Error('google: missing claims');
    return { sub: c['sub'], email: c['email'], name: c['name'] ?? c['given_name'] ?? '' };
  };
}
