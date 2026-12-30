interface Entry {
  times: number[];
  window: number;
}

const sweepEvery = 1_000;

export class Windows {
  readonly #entries = new Map<string, Entry>();
  #calls = 0;

  public get size(): number {
    return this.#entries.size;
  }

  public use(key: string, limit: number, window: number): number {
    const now = Date.now();
    if (++this.#calls % sweepEvery === 0) this.#sweep(now);

    const times = (this.#entries.get(key)?.times ?? []).filter(
      (time) => time > now - window,
    );
    const blocked = times.length >= limit;
    if (!blocked) times.push(now);
    this.#entries.set(key, { times, window });
    return blocked
      ? Math.max(1, Math.ceil((times[0]! + window - now) / 1_000))
      : 0;
  }

  public clear(): void {
    this.#entries.clear();
  }

  #sweep(now: number): void {
    for (const [key, { times, window }] of this.#entries)
      if (times.at(-1)! <= now - window) this.#entries.delete(key);
  }
}
