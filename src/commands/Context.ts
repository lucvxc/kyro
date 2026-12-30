import {
  ApplicationCommandOptionTypes,
  type Attachment,
  type Channel,
  type Guild,
  type InteractionCallbackData,
  type Role,
  type User,
} from "discordeno";

import type { ArgType } from "./Arg.ts";
import type { Entry } from "./Cmd.ts";
import { parse, type Parsed } from "./Parser.ts";
import { commandPath } from "./Path.ts";
import { Words } from "./Words.ts";
import { UserError } from "./Errors.ts";
import { Catalog } from "./Catalog.ts";
import {
  messageOptions,
  type MessageContent,
  type MessagePolicy,
} from "../ui/Message.ts";
import type {
  DiscordBot,
  DiscordInteraction as Interaction,
  DiscordMessage as Message,
} from "../core/Discord.ts";
import { runtimeStats } from "../core/Discord.ts";
import { Moderation } from "./Moderation.ts";
import { Server } from "../guild/Server.ts";
import { withStats, type GuildWithStats } from "../guild/Stats.ts";
import { Stats } from "../core/Stats.ts";
import { ChannelStats } from "../guild/ChannelStats.ts";
import { RoleStats } from "../guild/RoleStats.ts";
import { UserStats } from "../guild/UserStats.ts";
import { musicFor, type MusicContext } from "../plugins/music/index.ts";
import { Services, type ServiceToken } from "../core/Services.ts";
import { findChannel, findRole, findUser } from "../guild/Lookup.ts";

export type Source = "slash" | "message";
export type Input = Interaction | Message;
export type Reply = MessageContent;

export interface ContextOptions {
  source: Source;
  input: Input;
  command: Entry;
  bot: DiscordBot;
  words?: Words;
  users?: readonly User[];
  commands?: Catalog;
  prefix?: string;
  services?: Services;
  signal?: AbortSignal;
  messagePolicy?: MessagePolicy;
}

export class Context {
  public readonly source: Source;
  public readonly input: Input;
  public readonly command: Entry;
  public readonly client: DiscordBot;
  public readonly raw: readonly string[];
  public readonly commands: Catalog;
  public readonly prefix: string;
  public readonly services: Services;
  public readonly signal: AbortSignal;
  public readonly messagePolicy: MessagePolicy;
  public readonly issue: string | undefined;
  readonly #values: ReadonlyMap<string, unknown>;
  #response: Message | undefined;
  #mod?: Moderation;
  #server?: Server;
  #stats?: Stats;
  #deferral: Promise<void> | undefined;

  public constructor(options: ContextOptions) {
    const words = options.words ?? new Words("");
    this.source = options.source;
    this.input = options.input;
    this.command = options.command;
    this.client = options.bot;
    this.raw = words.values;
    this.commands = options.commands ?? new Catalog([]);
    this.prefix = options.prefix ?? "/";
    this.services = options.services ?? new Services();
    this.signal = options.signal ?? new AbortController().signal;
    this.messagePolicy = options.messagePolicy ?? {};

    const parsed = this.message
      ? this.#parse(this.message, words, options.users ?? [])
      : { values: interactionValues(this.input as Interaction) };
    this.#values = parsed.values;
    this.issue = parsed.issue;
  }

  public get author(): User {
    return this.message?.author ?? (this.input as Interaction).user;
  }

  public get guild(): GuildWithStats | null {
    const guild =
      this.#cachedGuild ?? (this.interaction?.guild as Guild | undefined);
    return guild ? withStats(guild) : null;
  }

  public get guildId(): bigint | undefined {
    return this.input.guildId;
  }

  public get channelId(): bigint {
    const id = this.input.channelId;
    if (!id) throw new UserError("This interaction has no channel.");
    return id;
  }

  public get interaction(): Interaction | null {
    return this.source === "slash" ? (this.input as Interaction) : null;
  }

  public get message(): Message | null {
    return this.source === "message" ? (this.input as Message) : null;
  }

  public get mod(): Moderation {
    return (this.#mod ??= new Moderation(
      this.client,
      this.guildId,
      this.author,
    ));
  }
  public get server(): Server {
    if (!this.guildId)
      throw new UserError("This action can only be used in a server.");
    return (this.#server ??= new Server(this.client, this.guildId));
  }
  public get stats(): Stats {
    return (this.#stats ??= new Stats(this.client));
  }
  public get music(): MusicContext {
    const music = musicFor(this.client);
    if (!music)
      throw new UserError("The NodeLink music plugin is not enabled.");
    return music.context(this);
  }

  public string(name: string): string | null {
    return this.#value(name, "string") as string | null;
  }

  public number(name: string): number | null {
    return this.#value(name, "number") as number | null;
  }
  public integer(name: string): number | null {
    return this.#value(name, "integer") as number | null;
  }

  public boolean(name: string): boolean | null {
    return this.#value(name, "boolean") as boolean | null;
  }

  public user(name: string): User | null {
    return this.#value(name, "user") as User | null;
  }

  public role(name: string): Role | null {
    return this.#value(name, "role") as Role | null;
  }

  public channel(name: string): Channel | null {
    return this.#value(name, "channel") as Channel | null;
  }
  public attachment(name: string): Attachment | null {
    return this.#value(name, "attachment") as Attachment | null;
  }

  public channelStats(name: string): ChannelStats {
    const channel =
      this.channel(name) ?? (this.interaction?.channel as Channel | undefined);
    if (!channel?.id) throw new UserError("I could not find that channel.");
    return new ChannelStats(channel as Channel);
  }
  public roleStats(name: string): RoleStats {
    const role = this.role(name);
    if (!role) throw new UserError("I could not find that role.");
    const members = [...(this.#cachedGuild?.members?.values() ?? [])];
    return new RoleStats(
      role,
      members.filter((member) => member.roles.includes(role.id)).length,
    );
  }
  public async userStats(name: string): Promise<UserStats> {
    const selected = this.user(name) ?? this.author;
    const user = await this.client.helpers
      .getUser(selected.id)
      .catch(() => selected);
    return this.#userStats(user);
  }
  public async ownerStats(): Promise<UserStats> {
    if (!this.guildId)
      throw new UserError("This command can only be used in a server.");
    const { ownerId } =
      this.#cachedGuild ?? (await this.client.helpers.getGuild(this.guildId));
    return this.#userStats(await this.client.helpers.getUser(ownerId));
  }

  public async reply(content: Reply): Promise<void> {
    const options = messageOptions(content, false, this.messagePolicy);
    if (this.message) {
      this.#response = await this.client.helpers.sendMessage(this.channelId, {
        ...options,
        messageReference: {
          messageId: this.message.id,
          failIfNotExists: false,
        },
      });
      return;
    }
    const interaction = this.input as Interaction;
    const deferral = this.#deferral;
    await deferral;
    this.#remember(
      await (deferral
        ? interaction.edit(options)
        : interaction.respond(options)),
    );
    this.#deferral = undefined;
  }

  public async defer(privateResponse = false): Promise<void> {
    const interaction = this.#requireInteraction("commands can be deferred");
    if (!interaction.acknowledged)
      this.#deferral = interaction.defer(privateResponse).then(() => undefined);
    else this.#deferral ??= Promise.resolve();
    await this.#deferral;
  }

  public deferPrivate(): Promise<void> {
    return this.defer(true);
  }

  public get waiting(): boolean {
    return Boolean(
      this.interaction && (!this.interaction.acknowledged || this.#deferral),
    );
  }

  public async editReply(content: Reply): Promise<void> {
    const interaction = this.#requireInteraction("responses can be edited");
    await this.#deferral;
    this.#remember(
      await interaction.edit(
        messageOptions(content, false, this.messagePolicy),
      ),
    );
    this.#deferral = undefined;
  }

  public async followUp(
    content: Reply,
    privateResponse = false,
  ): Promise<void> {
    const interaction = this.#requireInteraction(
      "responses can have follow-ups",
    );
    await this.#deferral;
    this.#remember(
      await interaction.respond(
        messageOptions(content, privateResponse, this.messagePolicy),
      ),
    );
    this.#deferral = undefined;
  }

  public async deleteReply(messageId?: bigint): Promise<void> {
    await this.#requireInteraction("responses can be deleted").delete(
      messageId,
    );
  }

  public service<T>(token: ServiceToken<T>): T {
    return this.services.get(token);
  }

  public async send(channel: Channel | bigint, content: Reply): Promise<void> {
    await this.client.helpers.sendMessage(
      typeof channel === "bigint" ? channel : channel.id,
      messageOptions(content, false, this.messagePolicy),
    );
  }

  public async showModal(modal: InteractionCallbackData): Promise<void> {
    await this.#requireInteraction("commands can open modals").respond(modal);
  }

  public get response(): Message | undefined {
    return this.#response;
  }

  get #cachedGuild(): Guild | undefined {
    return this.guildId
      ? runtimeStats(this.client).guildObjects.get(this.guildId)
      : undefined;
  }

  #parse(message: Message, words: Words, users: readonly User[]): Parsed {
    const guild = this.#cachedGuild;
    const known = [message.author, ...(message.mentions ?? []), ...users];
    return parse(this.command.args, words, {
      user: (value) => findUser(guild, value, known),
      role: (value) => guild && findRole(guild, value),
      channel: (value) => guild && findChannel(guild, value),
      attachments: message.attachments,
    });
  }

  async #userStats(user: User): Promise<UserStats> {
    const member = this.guildId
      ? await this.client.helpers
          .getMember(this.guildId, user.id)
          .catch(() => null)
      : null;
    return new UserStats(user, member, this.#cachedGuild);
  }

  #remember(response: unknown): void {
    if (response && typeof response === "object" && "id" in response)
      this.#response = response as Message;
  }

  #requireInteraction(action: string): Interaction {
    if (!this.interaction) throw new Error(`Only interaction ${action}.`);
    return this.interaction;
  }

  #value(name: string, type: ArgType): unknown {
    const arg = this.command.args?.[name];
    if (!arg) throw new Error(`Argument "${name}" is not defined.`);
    if (arg.type !== type)
      throw new TypeError(`Argument "${name}" is ${arg.type}, not ${type}.`);
    return this.#values.get(name) ?? arg.default ?? null;
  }
}

function interactionValues(
  interaction: Interaction,
): ReadonlyMap<string, unknown> {
  const { options } = commandPath(interaction.data);
  const resolved = interaction.data?.resolved;
  const collections = {
    [ApplicationCommandOptionTypes.User]: resolved?.users,
    [ApplicationCommandOptionTypes.Role]: resolved?.roles,
    [ApplicationCommandOptionTypes.Channel]: resolved?.channels,
    [ApplicationCommandOptionTypes.Attachment]: resolved?.attachments,
  };
  return new Map<string, unknown>(
    options.map(({ name, type, value }): [string, unknown] => {
      if (!(type in collections) || value == null) return [name, value];
      const collection = collections[type as keyof typeof collections];
      return [name, collection?.get(BigInt(value)) ?? null];
    }),
  );
}
