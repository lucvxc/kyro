import { Cache, type CacheOptions } from "./Cache.ts";

export interface StoreOptions<K, V> extends CacheOptions {
  key?(key: K): string;
  load(key: K): V | Promise<V>;
  save?(key: K, value: V): void | Promise<void>;
}

export class Store<K, V> {
  readonly #cache: Cache<V>;
  readonly #pending = new Map<string, Promise<V>>();
  readonly #updates = new Map<string, Promise<unknown>>();
  readonly #key: (key: K) => string;
  readonly #load: (key: K) => V | Promise<V>;
  readonly #save?: (key: K, value: V) => void | Promise<void>;

  public constructor(options: StoreOptions<K, V>) {
    this.#cache = new Cache(options);
    this.#key = options.key ?? ((value) => String(value));
    this.#load = options.load;
    this.#save = options.save;
  }

  public async get(key: K): Promise<V> {
    const id = this.#key(key);
    const cached = this.#cache.find(id);
    if (cached) return cached.value;
    return this.#pending.get(id) ?? this.#request(id, key);
  }

  public async set(key: K, value: V): Promise<V> {
    if (!this.#save) throw new Error("This store is read-only.");
    await this.#save(key, value);
    this.prime(key, value);
    return value;
  }

  public update(key: K, change: (value: V) => V | Promise<V>): Promise<V> {
    const id = this.#key(key);
    const run = async (): Promise<V> =>
      this.set(key, await change(await this.get(key)));
    const update = (this.#updates.get(id) ?? Promise.resolve()).then(run, run);
    this.#updates.set(id, update);
    const clear = (): void => {
      if (this.#updates.get(id) === update) this.#updates.delete(id);
    };
    void update.then(clear, clear);
    return update;
  }

  public prime(key: K, value: V): this {
    const id = this.#key(key);
    this.#pending.delete(id);
    this.#cache.set(id, value);
    return this;
  }

  public delete(key: K): boolean {
    const id = this.#key(key);
    this.#pending.delete(id);
    return this.#cache.delete(id);
  }

  public clear(): void {
    this.#pending.clear();
    this.#cache.clear();
  }

  #request(id: string, key: K): Promise<V> {
    const request = (async () => this.#load(key))();
    this.#pending.set(id, request);
    const settle = (save: () => void): void => {
      if (this.#pending.get(id) !== request) return;
      this.#pending.delete(id);
      save();
    };
    void request.then(
      (value) => settle(() => this.#cache.set(id, value)),
      () => settle(() => undefined),
    );
    return request;
  }
}

export function store<K, V>(options: StoreOptions<K, V>): Store<K, V> {
  return new Store(options);
}
