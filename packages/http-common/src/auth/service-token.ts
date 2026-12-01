import { randomUUID } from 'node:crypto';
import { SERVICE_TOKEN_DEFAULTS, type ServiceScope } from '@canteenq/contracts';
import { SignJWT, decodeJwt, jwtVerify } from 'jose';
import { JWT_ALG, type PrivateKey, type PublicKey } from './keys.js';

export interface ServiceTokenSigner {
  /** Calling service, e.g. `api-gateway`. Also selects the verification key at the receiver. */
  issuer: string;
  privateKey: PrivateKey;
}

/** Short-lived token for one call to one target service with one scope. */
export async function signServiceToken(
  signer: ServiceTokenSigner,
  audience: string,
  scope: ServiceScope,
  now: Date = new Date(),
): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000);
  return new SignJWT({ scope })
    .setProtectedHeader({ alg: JWT_ALG, typ: 'JWT' })
    .setIssuer(signer.issuer)
    .setAudience(audience)
    .setIssuedAt(iat)
    .setExpirationTime(iat + SERVICE_TOKEN_DEFAULTS.ttlSeconds)
    .setJti(randomUUID())
    .sign(signer.privateKey);
}

export interface ServiceTokenVerifierOptions {
  /** Public key per allowed caller. Callers not listed are rejected. */
  callerKeys: ReadonlyMap<string, PublicKey>;
  /** This service's name; tokens minted for another service are rejected. */
  audience: string;
  now?: () => Date;
}

export class ServiceTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServiceTokenError';
  }
}

/** Returns the verified caller name. Throws `ServiceTokenError` on any failure. */
export async function verifyServiceToken(
  token: string,
  requiredScope: ServiceScope,
  options: ServiceTokenVerifierOptions,
): Promise<string> {
  try {
    const issuer = decodeJwt(token).iss;
    const key = issuer ? options.callerKeys.get(issuer) : undefined;
    if (!issuer || !key) throw new ServiceTokenError('unknown caller');
    const { payload } = await jwtVerify(token, key, {
      algorithms: [JWT_ALG],
      issuer,
      audience: options.audience,
      currentDate: options.now?.(),
      requiredClaims: ['exp', 'iat', 'jti'],
    });
    const scope = payload['scope'];
    if (scope !== requiredScope) throw new ServiceTokenError('scope not allowed');
    return issuer;
  } catch (err) {
    if (err instanceof ServiceTokenError) throw err;
    throw new ServiceTokenError('invalid service token');
  }
}
