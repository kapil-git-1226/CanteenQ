import { readFileSync } from 'node:fs';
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
