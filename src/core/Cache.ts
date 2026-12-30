export interface CacheOptions {
  ttl?: number;
  max?: number;
}

interface Item<T> {
  value: T;
  expires: number;
}

export class Cache<T = unknown> {
  readonly #items = new Map<string, Item<T>>();
  readonly #ttl: number;
  readonly #max: number;

  public constructor(options: CacheOptions = {}) {
    this.#ttl = (options.ttl ?? 60) * 1_000;
    this.#max = options.max ?? 1_000;
  }

  public get(key: string): T | undefined {
    return this.find(key)?.value;
  }

  public find(key: string): { readonly value: T } | undefined {
    const item = this.#items.get(key);
    if (!item) return undefined;
    this.#items.delete(key);
    if (item.expires <= Date.now()) return undefined;
    this.#items.set(key, item);
    return item;
  }

  public set(key: string, value: T, ttl = this.#ttl): this {
    this.#items.delete(key);
    this.#items.set(key, { value, expires: Date.now() + ttl });
    if (this.#items.size > this.#max)
      this.#items.delete(this.#items.keys().next().value!);
    return this;
  }

  public delete(key: string): boolean {
    return this.#items.delete(key);
  }

  public clear(): void {
    this.#items.clear();
  }

  public has(key: string): boolean {
    return this.find(key) !== undefined;
  }
}
