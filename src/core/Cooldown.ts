interface Use {
  expires: number;
  warned: boolean;
}

const sweepAt = 1_000;

export class Cooldown {
  readonly #uses = new Map<string, Use>();
  #limit = sweepAt;

  public get size(): number {
    return this.#uses.size;
  }

  public check(key: string, seconds: number): string | null | undefined {
    if (seconds <= 0) return undefined;

    const now = Date.now();
    const active = this.#uses.get(key);
    if (active && active.expires > now) {
      if (active.warned) return null;
      active.warned = true;
      return retryText(Math.ceil((active.expires - now) / 1_000));
    }

    this.#uses.set(key, { expires: now + seconds * 1_000, warned: false });
    if (this.#uses.size > this.#limit) this.#sweep(now);
    return undefined;
  }

  #sweep(now: number): void {
    for (const [key, use] of this.#uses)
      if (use.expires <= now) this.#uses.delete(key);
    this.#limit = Math.max(sweepAt, this.#uses.size * 2);
  }
}

export function retryText(seconds: number): string {
  return `Try again in ${seconds}s.`;
}
