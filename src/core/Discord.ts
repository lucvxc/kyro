import {
  createBot,
  createDesiredPropertiesObject,
  type Bot,
  type Channel,
  type CompleteDesiredProperties,
  type CreateGatewayManagerOptions,
  type CreateRestManagerOptions,
  type EventHandlers,
  type GatewayIntents,
  type Guild,
  type Member,
  type Role,
  type User,
  type VoiceState,
} from "discordeno";
import { customizers } from "./Customizers.ts";
import { log } from "./Log.ts";
import { snowflake } from "./Snowflake.ts";

type DesiredProperties = { guild: { presences: true } };
export type DiscordProperties = CompleteDesiredProperties<
  DesiredProperties,
  true
>;
export type DiscordBot = Bot<DiscordProperties>;
export type DiscordEvents = EventHandlers<DiscordProperties, 0>;
export type DiscordEvent = keyof DiscordEvents;
export type DiscordListener<K extends DiscordEvent> = DiscordEvents[K];
export type DiscordInteraction = Parameters<
  DiscordEvents["interactionCreate"]
>[0];
export type DiscordMessage = Parameters<DiscordEvents["messageCreate"]>[0];

type Listener = (...args: never[]) => unknown;
type Presence = NonNullable<Guild["presences"]>[number];
type Trackers = {
  [K in DiscordEvent]?: (
    state: RuntimeStats,
    ...args: Parameters<DiscordEvents[K]>
  ) => void;
};

export interface DiscordOptions {
  token: string;
  applicationId: bigint;
  intents: GatewayIntents;
  gateway?: Omit<CreateGatewayManagerOptions, "token" | "intents">;
  rest?: Omit<CreateRestManagerOptions, "token">;
}

export interface RuntimeStats {
  user?: User;
  guilds: Set<bigint>;
  guildObjects: Map<bigint, Guild>;
  guildMembers: Map<bigint, number>;
  voiceStates: Map<bigint, Map<bigint, VoiceState>>;
  startedAt?: number;
}

const stats = new WeakMap<DiscordBot, RuntimeStats>();
const presenceIndexes = new WeakMap<object, Map<bigint, number>>();

export function runtimeStats(bot: DiscordBot): RuntimeStats {
  return stats.get(bot) ?? emptyStats();
}

export async function freshMemberCount(
  bot: DiscordBot,
  guildId: string | bigint,
): Promise<number> {
  const id = snowflake(guildId);
  const state = runtimeStats(bot);
  const live = await bot.rest.getGuild(id, { counts: true });
  const count = live.approximateMemberCount ?? memberCount(state, id);
  setMemberCount(state, id, count);
  return count;
}

export class DiscordRuntime {
  public readonly bot: DiscordBot;
  readonly #listeners = new Map<DiscordEvent, Set<Listener>>();
  readonly #handlers = new Map<DiscordEvent, Listener>();
  readonly #stats = emptyStats();
  readonly #trackers = trackers((guildId, shardId) =>
    this.#ownedBy(guildId, shardId),
  );
  #ready = false;

  public constructor(options: DiscordOptions) {
    this.bot = createBot({
      token: options.token,
      applicationId: options.applicationId,
      intents: options.intents,
      gateway: options.gateway,
      rest: options.rest,
      events: new Proxy({} as Partial<DiscordEvents>, {
        get: (_target, name) => this.#handler(name as DiscordEvent),
      }),
      transformers: { customizers: customizers as never },
      desiredProperties: createDesiredPropertiesObject(
        { guild: { presences: false } },
        true,
      ) as unknown as DiscordProperties,
    });
    stats.set(this.bot, this.#stats);
  }

  public get isReady(): boolean {
    return this.#ready;
  }

  public on<K extends DiscordEvent>(
    name: K,
    listener: DiscordListener<K>,
  ): () => void {
    const listeners = this.#listeners.get(name) ?? new Set();
    listeners.add(listener as Listener);
    this.#listeners.set(name, listeners);
    return () => this.off(name, listener);
  }

  public once<K extends DiscordEvent>(
    name: K,
    listener: DiscordListener<K>,
  ): () => void {
    const remove = this.on(name, ((...args: never[]) => {
      remove();
      return (listener as Listener)(...args);
    }) as DiscordListener<K>);
    return remove;
  }

  public off<K extends DiscordEvent>(
    name: K,
    listener: DiscordListener<K>,
  ): void {
    const listeners = this.#listeners.get(name);
    listeners?.delete(listener as Listener);
    if (listeners?.size === 0) this.#listeners.delete(name);
  }

  public async start(): Promise<void> {
    const ready = this.#ready
      ? Promise.resolve()
      : new Promise<void>((resolve) => this.once("ready", () => resolve()));
    await this.bot.start();
    await ready;
  }

  public async stop(): Promise<void> {
    this.#ready = false;
    await this.bot.shutdown();
    const { queues } = this.bot.rest;
    for (const queue of queues.values()) {
      clearTimeout(queue.timeoutId);
      clearTimeout(queue.deleteQueueTimeout);
    }
    queues.clear();
  }

  #handler(name: DiscordEvent): Listener | undefined {
    const track = this.#trackers[name] as
      ((state: RuntimeStats, ...args: never[]) => void) | undefined;
    if (!track && !this.#listeners.has(name)) return undefined;

    let handler = this.#handlers.get(name);
    if (!handler) {
      handler = (...args) => {
        track?.(this.#stats, ...args);
        if (name === "ready") this.#ready = true;
        this.#emit(name, args);
      };
      this.#handlers.set(name, handler);
    }
    return handler;
  }

  #emit(name: DiscordEvent, args: never[]): void {
    for (const listener of this.#listeners.get(name) ?? []) {
      try {
        const result = listener(...args);
        if (result instanceof Promise)
          void result.catch((error) => fail(name, error));
      } catch (error) {
        fail(name, error);
      }
    }
  }

  #ownedBy(guildId: bigint, shardId: number): boolean {
    return this.bot.gateway.calculateShardId(guildId) === shardId;
  }
}

function trackers(
  ownedBy: (guildId: bigint, shardId: number) => boolean,
): Trackers {
  const setChannel = (state: RuntimeStats, channel: Channel): void => {
    if (channel.guildId)
      state.guildObjects
        .get(channel.guildId)
        ?.channels?.set(channel.id, channel);
  };
  const setRole = (state: RuntimeStats, role: Role): void => {
    state.guildObjects.get(role.guildId)?.roles?.set(role.id, role);
  };
  const setMember = (state: RuntimeStats, member: Member, user: User): void => {
    if (!member.id) return;
    member.user ??= user;
    state.guildObjects.get(member.guildId)?.members?.set(member.id, member);
  };

  return {
    ready(state, { user, guilds, shardId }) {
      state.user = user as User;
      state.startedAt ??= Date.now();
      const current = new Set(guilds);
      for (const id of state.guilds)
        if (!current.has(id) && ownedBy(id, shardId)) removeGuild(state, id);
      for (const id of guilds) state.guilds.add(id);
    },
    guildCreate(state, value) {
      const guild = value as Guild;
      state.guilds.add(guild.id);
      state.guildObjects.set(guild.id, guild);
      state.guildMembers.set(
        guild.id,
        guild.memberCount ??
          guild.approximateMemberCount ??
          guild.members?.size ??
          0,
      );
      state.voiceStates.set(
        guild.id,
        new Map(
          [...(guild.voiceStates?.values() ?? [])]
            .filter((voice) => voice.channelId)
            .map((voice) => [voice.userId, voice]),
        ),
      );
    },
    guildDelete: removeGuild,
    guildUnavailable() {},
    guildUpdate(state, value) {
      const guild = value as Guild;
      const current = state.guildObjects.get(guild.id);
      const snapshot = current ? assignDefined(current, guild) : guild;
      state.guildObjects.set(guild.id, snapshot);
      state.guildMembers.set(guild.id, memberCount(state, guild.id));
    },
    guildEmojisUpdate(state, { guildId, emojis }) {
      const guild = state.guildObjects.get(guildId);
      if (guild) guild.emojis = emojis as Guild["emojis"];
    },
    guildMemberAdd(state, member, user) {
      setMemberCount(
        state,
        member.guildId,
        memberCount(state, member.guildId) + 1,
      );
      setMember(state, member as Member, user as User);
    },
    guildMemberUpdate(state, member, user) {
      setMember(state, member as Member, user as User);
    },
    guildMemberRemove(state, user, guildId) {
      setMemberCount(state, guildId, memberCount(state, guildId) - 1);
      state.guildObjects.get(guildId)?.members?.delete(user.id);
    },
    presenceUpdate(state, presence) {
      const guild = state.guildObjects.get(presence.guildId);
      if (guild) setPresence(guild, presence as Presence);
    },
    channelCreate: (state, channel) => setChannel(state, channel as Channel),
    channelUpdate: (state, channel) => setChannel(state, channel as Channel),
    channelDelete(state, { id, guildId }) {
      if (guildId) state.guildObjects.get(guildId)?.channels?.delete(id);
    },
    roleCreate: (state, role) => setRole(state, role as Role),
    roleUpdate: (state, role) => setRole(state, role as Role),
    roleDelete(state, { guildId, roleId }) {
      state.guildObjects.get(guildId)?.roles?.delete(roleId);
    },
    voiceStateUpdate(state, voice) {
      const guild = state.voiceStates.get(voice.guildId) ?? new Map();
      if (voice.channelId) guild.set(voice.userId, voice);
      else guild.delete(voice.userId);
      state.voiceStates.set(voice.guildId, guild);
    },
  };
}

function emptyStats(): RuntimeStats {
  return {
    guilds: new Set(),
    guildObjects: new Map(),
    guildMembers: new Map(),
    voiceStates: new Map(),
  };
}

function removeGuild(state: RuntimeStats, guildId: bigint): void {
  state.guilds.delete(guildId);
  state.guildObjects.delete(guildId);
  state.guildMembers.delete(guildId);
  state.voiceStates.delete(guildId);
}

function setPresence(guild: Guild, presence: Presence): void {
  const list = (guild.presences ??= []);
  let index = presenceIndexes.get(list);
  if (!index) {
    index = new Map(list.map((entry, position) => [entry.user.id, position]));
    presenceIndexes.set(list, index);
  }
  const position = index.get(presence.user.id) ?? list.length;
  list[position] = presence;
  index.set(presence.user.id, position);
}

function memberCount(state: RuntimeStats, guildId: bigint): number {
  const guild = state.guildObjects.get(guildId);
  return (
    guild?.memberCount ??
    state.guildMembers.get(guildId) ??
    guild?.members?.size ??
    0
  );
}

function setMemberCount(
  state: RuntimeStats,
  guildId: bigint,
  value: number,
): void {
  const count = Math.max(0, value);
  const guild = state.guildObjects.get(guildId);
  state.guildMembers.set(guildId, count);
  if (guild) guild.memberCount = count;
}

function assignDefined<T extends object>(target: T, source: T): T {
  for (const [key, value] of Object.entries(source))
    if (value !== undefined) (target as Record<string, unknown>)[key] = value;
  return target;
}

function fail(name: DiscordEvent, error: unknown): void {
  log.error(`Listener for "${name}" failed.`, error);
}
