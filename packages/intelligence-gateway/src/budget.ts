/** Experimental in-memory budget; not a distributed or monetary limit. */
export class RequestBudget {
  #remaining: number;
  constructor(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('Invalid budget');
    this.#remaining = limit;
  }
  get remaining(): number { return this.#remaining; }
  reserve(): void {
    if (this.#remaining === 0) throw new Error('Request budget exhausted');
    this.#remaining--;
  }
}
