import { Windows } from "./Window.ts";

export type RateLimitScope = "user" | "guild" | "channel" | "global";

export interface RateLimitAdapter {
  consume(key: string, limit: number, windowMs: number): Promise<number>;
  clear?(): void | Promise<void>;
}

export interface RateLimitPolicy {
  limit: number;
  window: number;
  scope?: RateLimitScope;
  adapter?: RateLimitAdapter;
}

export interface ScopeIds {
  userId: bigint;
  guildId?: bigint;
  channelId?: bigint;
}

export class MemoryRateLimitAdapter implements RateLimitAdapter {
  readonly #uses = new Windows();

  public async consume(
    key: string,
    limit: number,
    windowMs: number,
  ): Promise<number> {
    return this.#uses.use(key, limit, windowMs);
  }

  public clear(): void {
    this.#uses.clear();
  }
}

export function scopeKey(
  name: string,
  scope: RateLimitScope,
  ids: ScopeIds,
): string {
  const subjects = {
    global: "global",
    guild: ids.guildId ?? "dm",
    channel: ids.channelId ?? "none",
    user: ids.userId,
  };
  return `${name}:${scope}:${subjects[scope]}`;
}

export function consumeLimit(
  name: string,
  policy: RateLimitPolicy,
  ids: ScopeIds,
  fallback: RateLimitAdapter,
): Promise<number> {
  return (policy.adapter ?? fallback).consume(
    scopeKey(name, policy.scope ?? "user", ids),
    policy.limit,
    policy.window * 1_000,
  );
}

export function validateRateLimit(policy: RateLimitPolicy): void {
  if (!Number.isInteger(policy.limit) || policy.limit < 1)
    throw new TypeError("Rate-limit limit must be a positive integer.");
  if (!Number.isFinite(policy.window) || policy.window <= 0)
    throw new TypeError("Rate-limit window must be positive seconds.");
}
