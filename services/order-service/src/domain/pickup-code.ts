import { createHash, createHmac } from 'node:crypto';

/** Crockford base32: no I, L, O or U, so a code read aloud or typed by hand is unambiguous. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_BYTES = 15; // 120 bits of entropy, 24 characters

function base32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/**
 * The opaque pickup code of one order: an HMAC of the order id under a server secret. It carries
 * no personal data. Deriving it (instead of storing it) means the database never holds a usable
 * code, yet the owner can always be shown it again; only its hash is stored, for staff lookup.
 */
export function derivePickupCode(secret: string, orderId: string): string {
  const mac = createHmac('sha256', secret).update(`pickup:${orderId}`).digest();
  return base32(mac.subarray(0, CODE_BYTES));
}

export function hashPickupCode(code: string): string {
  return createHash('sha256').update(code.toUpperCase()).digest('hex');
}
