export class WorkTracker {
  readonly #active = new Set<Promise<unknown>>();
  readonly #controller = new AbortController();

  public get signal(): AbortSignal {
    return this.#controller.signal;
  }

  public get size(): number {
    return this.#active.size;
  }

  public get accepting(): boolean {
    return !this.signal.aborted;
  }

  public async run<T>(work: () => Promise<T>): Promise<T> {
    if (!this.accepting) throw new Error("Kyro is shutting down.");
    const promise = (async () => work())();
    this.#active.add(promise);
    try {
      return await promise;
    } finally {
      this.#active.delete(promise);
    }
  }

  public limit(timeout: number): AbortSignal {
    return timeout > 0
      ? AbortSignal.any([this.signal, AbortSignal.timeout(timeout)])
      : this.signal;
  }

  public stop(): void {
    this.#controller.abort(new Error("Kyro is shutting down."));
  }

  public async drain(timeout = 10_000): Promise<void> {
    if (!this.#active.size) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled(this.#active),
      new Promise((resolve) => (timer = setTimeout(resolve, timeout))),
    ]);
    clearTimeout(timer);
  }
}
