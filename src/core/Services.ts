export type ServiceToken<T = unknown> =
  string | symbol | (abstract new (...args: never[]) => T);

export interface Disposable {
  dispose(): void | Promise<void>;
}

export class Services {
  readonly #values = new Map<ServiceToken, unknown>();

  public constructor(entries?: Iterable<readonly [ServiceToken, unknown]>) {
    for (const [token, value] of entries ?? []) this.set(token, value);
  }

  public set<T>(token: ServiceToken<T>, value: T): this {
    if (this.#values.has(token))
      throw new Error(`Service ${label(token)} is already registered.`);
    return this.replace(token, value);
  }

  public replace<T>(token: ServiceToken<T>, value: T): this {
    this.#values.set(token, value);
    return this;
  }

  public has(token: ServiceToken): boolean {
    return this.#values.has(token);
  }

  public get<T>(token: ServiceToken<T>): T {
    if (!this.#values.has(token))
      throw new Error(`Service ${label(token)} is not registered.`);
    return this.#values.get(token) as T;
  }

  public optional<T>(token: ServiceToken<T>): T | undefined {
    return this.#values.get(token) as T | undefined;
  }

  public get tokens(): ServiceToken[] {
    return [...this.#values.keys()];
  }

  public async dispose(tokens = this.tokens): Promise<void> {
    const values = [...new Set(tokens.map((token) => this.#values.get(token)))];
    for (const token of tokens) this.#values.delete(token);
    const errors: unknown[] = [];
    for (const value of values.reverse()) {
      try {
        if (isDisposable(value)) await value.dispose();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length)
      throw new AggregateError(errors, "Some services could not be disposed.");
  }
}

function isDisposable(value: unknown): value is Disposable {
  return (
    typeof value === "object" &&
    value !== null &&
    "dispose" in value &&
    typeof value.dispose === "function"
  );
}

function label(token: ServiceToken): string {
  return typeof token === "function" ? token.name : String(token);
}
