import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { importPKCS8, importSPKI } from 'jose';

export type PublicKey = Awaited<ReturnType<typeof importSPKI>>;
export type PrivateKey = Awaited<ReturnType<typeof importPKCS8>>;

export const JWT_ALG = 'ES256';

export function importPublicKey(pem: string): Promise<PublicKey> {
  return importSPKI(pem, JWT_ALG);
}

export function importPrivateKey(pem: string): Promise<PrivateKey> {
  return importPKCS8(pem, JWT_ALG);
}

export async function loadPublicKeyFile(path: string): Promise<PublicKey> {
  return importPublicKey(readFileSync(path, 'utf8'));
}

export async function loadPrivateKeyFile(path: string): Promise<PrivateKey> {
  return importPrivateKey(readFileSync(path, 'utf8'));
}

/**
 * Load every `<caller-name>.pem` public key in a directory, keyed by caller name. Used to build
 * the allowlist for `requireServiceAuth`. `skipPrefix` excludes this service's own access-token
 * key file (named `access-public.pem` by convention), which is never a valid caller identity.
 */
export async function loadCallerPublicKeys(
  dir: string,
  skipPrefix = 'access',
): Promise<Map<string, PublicKey>> {
  const keys = new Map<string, PublicKey>();
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.pem') || file.startsWith(skipPrefix)) continue;
    const pem = readFileSync(join(dir, file), 'utf8');
    keys.set(basename(file, '.pem'), await importPublicKey(pem));
  }
  return keys;
}
