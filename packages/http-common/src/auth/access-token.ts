import { randomUUID } from 'node:crypto';
import { accessClaimsSchema, JWT_DEFAULTS, type AccessClaims } from '@canteenq/contracts';
import { SignJWT, jwtVerify, errors } from 'jose';
import { JWT_ALG, type PrivateKey, type PublicKey } from './keys.js';

export type TokenFailure = 'expired' | 'invalid';

export class AuthTokenError extends Error {
  constructor(
    public readonly reason: TokenFailure,
    message: string,
  ) {
    super(message);
    this.name = 'AuthTokenError';
  }
}

export interface AccessTokenSigner {
  privateKey: PrivateKey;
  issuer?: string;
  audience?: string;
  ttlSeconds?: number;
}

export interface AccessTokenVerifierOptions {
  publicKey: PublicKey;
  issuer?: string;
  audience?: string;
  /** Test hook. */
  now?: () => Date;
}

export interface VerifiedAccessToken extends AccessClaims {
  jti: string;
  exp: number;
}

export async function signAccessToken(
  signer: AccessTokenSigner,
  claims: AccessClaims,
  now: Date = new Date(),
): Promise<{ token: string; expiresIn: number }> {
  const ttl = signer.ttlSeconds ?? JWT_DEFAULTS.accessTtlSeconds;
  const iat = Math.floor(now.getTime() / 1000);
  const token = await new SignJWT({
    role: claims.role,
    tv: claims.tv,
    ...(claims.outletId ? { outletId: claims.outletId } : {}),
  })
    .setProtectedHeader({ alg: JWT_ALG, typ: 'JWT' })
    .setSubject(claims.sub)
    .setIssuer(signer.issuer ?? JWT_DEFAULTS.issuer)
    .setAudience(signer.audience ?? JWT_DEFAULTS.audience)
    .setIssuedAt(iat)
    .setExpirationTime(iat + ttl)
    .setJti(randomUUID())
    .sign(signer.privateKey);
  return { token, expiresIn: ttl };
}

/**
 * Verify signature, algorithm (ES256 only, so `none` and HS256 downgrade attacks fail), issuer,
 * audience and expiry, then validate the claim shape.
 */
export async function verifyAccessToken(
  token: string,
  options: AccessTokenVerifierOptions,
): Promise<VerifiedAccessToken> {
  try {
    const { payload } = await jwtVerify(token, options.publicKey, {
      algorithms: [JWT_ALG],
      issuer: options.issuer ?? JWT_DEFAULTS.issuer,
      audience: options.audience ?? JWT_DEFAULTS.audience,
      currentDate: options.now?.(),
      requiredClaims: ['sub', 'exp', 'iat', 'jti'],
    });
    const claims = accessClaimsSchema.parse({
      sub: payload.sub,
      role: payload['role'],
      outletId: payload['outletId'],
      tv: payload['tv'],
    });
    return { ...claims, jti: payload.jti as string, exp: payload.exp as number };
  } catch (err) {
    if (err instanceof errors.JWTExpired) throw new AuthTokenError('expired', 'token expired');
    throw new AuthTokenError('invalid', 'invalid token');
  }
}

export type AccessTokenVerifier = (token: string) => Promise<VerifiedAccessToken>;

export function createAccessTokenVerifier(
  options: AccessTokenVerifierOptions,
): AccessTokenVerifier {
  return (token) => verifyAccessToken(token, options);
}
