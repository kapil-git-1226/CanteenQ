/** Opens after three failed account lookups. Only one caller can probe after the cooldown. */
export class AccountBreaker {
  private failures = 0;
  private reopenAt = 0;
  private probing = false;
  private generation = 0;

  constructor(private readonly now = Date.now) {}

  async run<T>(lookup: () => Promise<T>): Promise<T> {
    const probing = this.reopenAt > 0;
    if (probing && (this.probing || this.now() < this.reopenAt)) {
      throw new Error('account service circuit is open');
    }
    if (probing) this.probing = true;
    const generation = this.generation;
    try {
      const result = await lookup();
      if (generation === this.generation) {
        this.failures = 0;
        this.reopenAt = 0;
      }
      return result;
    } catch (err) {
      if (generation === this.generation && (probing || ++this.failures >= 3)) {
        this.reopenAt = this.now() + 5000;
        this.generation++;
      }
      throw err;
    } finally {
      if (probing) this.probing = false;
    }
  }
}
