import bcrypt from 'bcrypt';

const MAX_BYTES = 72;

/** bcrypt wrapper. Cost 12 by default; lowered only through BCRYPT_COST in tests. */
export class PasswordService {
  private dummyHash: Promise<string> | undefined;

  constructor(private readonly cost: number) {}

  hash(plain: string): Promise<string> {
    return bcrypt.hash(plain, this.cost);
  }

  /** Over-long input is rejected rather than silently truncated by bcrypt. */
  async verify(plain: string, hash: string): Promise<boolean> {
    if (Buffer.byteLength(plain, 'utf8') > MAX_BYTES) return false;
    return bcrypt.compare(plain, hash);
  }

  /**
   * Burn the same CPU as a real check when the account does not exist, so response time does not
   * reveal which emails are registered.
   */
  async verifyAgainstDummy(plain: string): Promise<false> {
    this.dummyHash ??= bcrypt.hash('canteenq-dummy-password-1', this.cost);
    await this.verify(plain, await this.dummyHash);
    return false;
  }
}
