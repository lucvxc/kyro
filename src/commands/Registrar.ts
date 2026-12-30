import type { CreateApplicationCommand } from "discordeno";
import type { DiscordBot } from "../core/Discord.ts";
import { compileSlash } from "./Compiler.ts";
import type { Registry } from "./Registry.ts";

type Scope = "global" | `guild:${string}`;

export interface RegistrarOptions {
  bot: DiscordBot;
  guildID?: string;
  guilds?: readonly string[];
  retries?: number;
  lock?: SyncLock;
}

export interface SyncLock {
  run<T>(key: string, operation: () => Promise<T>): Promise<T>;
}

export interface SyncDiff {
  scope: Scope;
  added: readonly string[];
  removed: readonly string[];
  retained: readonly string[];
  updated: readonly string[];
}

interface Payload {
  guild?: string;
  commands: CreateApplicationCommand[];
}

const comparedFields = [
  "type",
  "name",
  "description",
  "required",
  "autocomplete",
  "choices",
  "value",
  "minValue",
  "maxValue",
  "minLength",
  "maxLength",
  "channelTypes",
  "options",
];

export class Registrar {
  readonly #options: RegistrarOptions;
  #lastSync?: number;

  public constructor(options: RegistrarOptions) {
    this.#options = options;
  }

  public get lastSync(): number | undefined {
    return this.#lastSync;
  }

  public payloads(registry: Registry): Payload[] {
    const { guildID, guilds = [] } = this.#options;
    const commands = registry.values();
    if (guildID) return [{ guild: guildID, commands: compileSlash(commands) }];

    const scopes = new Set([
      ...guilds,
      ...commands.flatMap((command) => command.guilds),
    ]);
    return [
      {
        commands: compileSlash(
          commands.filter((command) => !command.guilds.length),
        ),
      },
      ...[...scopes].map((guild) => ({
        guild,
        commands: compileSlash(
          commands.filter((command) => command.guilds.includes(guild)),
        ),
      })),
    ];
  }

  public async sync(registry: Registry): Promise<void> {
    const { guildID, lock, retries = 2 } = this.#options;
    const payloads = this.payloads(registry);
    const operation = async (): Promise<void> => {
      await Promise.all(
        payloads.map((payload) => retry(() => this.#upsert(payload), retries)),
      );
    };
    await (lock
      ? lock.run(`kyro:commands:${guildID ?? "global"}`, operation)
      : operation());
    this.#lastSync = Date.now();
  }

  public diff(registry: Registry): Promise<SyncDiff[]> {
    const { helpers } = this.#options.bot;
    return Promise.all(
      this.payloads(registry).map(async ({ guild, commands }) =>
        makeDiff(
          guild ? `guild:${guild}` : "global",
          guild
            ? await helpers.getGuildApplicationCommands(guild)
            : await helpers.getGlobalApplicationCommands(),
          commands,
        ),
      ),
    );
  }

  #upsert({ guild, commands }: Payload): Promise<unknown> {
    const { helpers } = this.#options.bot;
    return guild
      ? helpers.upsertGuildApplicationCommands(guild, commands)
      : helpers.upsertGlobalApplicationCommands(commands);
  }
}

function makeDiff(
  scope: Scope,
  current: readonly { name: string }[],
  desired: readonly { name: string }[],
): SyncDiff {
  const before = new Map(current.map((item) => [item.name, item]));
  const after = new Map(desired.map((item) => [item.name, item]));
  const retained = [...after.keys()].filter((name) => before.has(name));
  return {
    scope,
    added: [...after.keys()].filter((name) => !before.has(name)),
    removed: [...before.keys()].filter((name) => !after.has(name)),
    retained,
    updated: retained.filter(
      (name) => shape(before.get(name)) !== shape(after.get(name)),
    ),
  };
}

function shape(value: unknown): string {
  return JSON.stringify(pick(value));
}

function pick(value: unknown): unknown {
  if (Array.isArray(value)) return value.length ? value.map(pick) : undefined;
  if (typeof value !== "object" || value === null)
    return value === false ? undefined : (value ?? undefined);
  const item = value as Record<string, unknown>;
  return Object.fromEntries(
    comparedFields.map((field) => [field, pick(item[field])]),
  );
}

async function retry<T>(
  operation: () => Promise<T>,
  retries: number,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= retries) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
    }
  }
}
