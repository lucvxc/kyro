import { Windows } from "./Window.ts";

export interface LimitOptions {
  max: number;
  window: number;
}

export class Limit {
  readonly #max: number;
  readonly #window: number;
  readonly #uses = new Windows();

  public constructor(options: LimitOptions) {
    if (!(options.max >= 1) || !(options.window > 0))
      throw new TypeError("Invalid rate limit.");
    this.#max = options.max;
    this.#window = options.window * 1_000;
  }

  public check(key: string): number {
    return this.#uses.use(key, this.#max, this.#window);
  }

  public clear(): void {
    this.#uses.clear();
  }
}
