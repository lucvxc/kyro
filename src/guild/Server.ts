import {
  OverwriteTypes,
  snowflakeToTimestamp,
  type Channel,
  type CreateGuildChannel,
  type Member,
  type Message,
  type ModifyChannel,
  type PermissionStrings,
  type Role,
} from "discordeno";
import { runtimeStats, type DiscordBot } from "../core/Discord.ts";
import { UserError } from "../commands/Errors.ts";
import { BotProfile } from "./BotProfile.ts";
import { can, getMemberPermissions, rolePermissions } from "./Permissions.ts";

type Target = { id: bigint } | string | bigint;
type CleanKind = "bots" | "links" | "images" | "embeds" | "files";

const messagePage = 100;
const bulkDeleteAge = 14 * 86_400_000 - 60_000;

function idOf(target: Target): bigint {
  if (typeof target === "object") return target.id;
  return BigInt(String(target).replace(/\D/g, ""));
}

export class Server {
  public readonly roles: Roles;
  public readonly members: Members;
  public readonly channels: Channels;
  public readonly threads: Threads;
  public readonly permissions: Permissions;
  public readonly settings: Settings;
  public readonly profile: BotProfile;
  public constructor(
    public readonly bot: DiscordBot,
    public readonly guildId: bigint,
  ) {
    this.roles = new Roles(bot, guildId);
    this.members = new Members(bot, guildId);
    this.channels = new Channels(bot, guildId);
    this.threads = new Threads(bot);
    this.permissions = new Permissions(bot, guildId);
    this.settings = new Settings(bot, guildId);
    this.profile = new BotProfile(bot, guildId);
  }
}
export class Roles {
  public constructor(
    private readonly bot: DiscordBot,
    private readonly guildId: bigint,
  ) {}
  public add(
    target: Target,
    role: Role | string | bigint,
    reason?: string,
  ): Promise<void> {
    return this.bot.helpers.addRole(
      this.guildId,
      idOf(target),
      idOf(role),
      reason,
    );
  }
  public remove(
    target: Target,
    role: Role | string | bigint,
    reason?: string,
  ): Promise<void> {
    return this.bot.helpers.removeRole(
      this.guildId,
      idOf(target),
      idOf(role),
      reason,
    );
  }
  public create(name: string, color?: number, reason?: string): Promise<Role> {
    return this.bot.helpers.createRole(this.guildId, { name, color }, reason);
  }
  public async snapshot(target: Target): Promise<string[]> {
    return (
      await this.bot.helpers.getMember(this.guildId, idOf(target))
    ).roles.map(String);
  }
  public async restore(
    target: Target,
    roles: readonly string[],
    reason?: string,
  ): Promise<void> {
    const member = await this.bot.helpers.getMember(this.guildId, idOf(target));
    const desired = roles.map(BigInt);
    await Promise.all([
      ...member.roles
        .filter((id) => !desired.includes(id))
        .map((id) =>
          this.bot.helpers.removeRole(this.guildId, member.id, id, reason),
        ),
      ...desired
        .filter((id) => !member.roles.includes(id))
        .map((id) =>
          this.bot.helpers.addRole(this.guildId, member.id, id, reason),
        ),
    ]);
  }
}
export class Members {
  public constructor(
    private readonly bot: DiscordBot,
    private readonly guildId: bigint,
  ) {}
  public get(target: Target): Promise<Member> {
    return this.bot.helpers.getMember(this.guildId, idOf(target)).catch(() => {
      throw new UserError("That user is not in this server.");
    });
  }
  public async nickname(
    target: Target,
    value: string | null,
    reason?: string,
  ): Promise<void> {
    await this.bot.helpers.editMember(
      this.guildId,
      idOf(target),
      { nick: value },
      reason,
    );
  }
  public async timeout(
    target: Target,
    duration: number | null,
    reason?: string,
  ): Promise<void> {
    await this.bot.helpers.editMember(
      this.guildId,
      idOf(target),
      {
        communicationDisabledUntil:
          duration === null
            ? null
            : new Date(Date.now() + duration).toISOString(),
      },
      reason,
    );
  }
}
export class Channels {
  public constructor(
    private readonly bot: DiscordBot,
    private readonly guildId: bigint,
  ) {}
  public create(
    name: string,
    type: CreateGuildChannel["type"],
    reason?: string,
  ): Promise<Channel> {
    return this.bot.helpers.createChannel(this.guildId, { name, type }, reason);
  }
  public delete(channel: Channel, reason?: string): Promise<void> {
    return this.bot.helpers.deleteChannel(channel.id, reason);
  }
  public lock(channel: Target, reason?: string): Promise<void> {
    return this.#deny(channel, "SEND_MESSAGES", true, reason);
  }
  public unlock(channel: Target, reason?: string): Promise<void> {
    return this.#deny(channel, "SEND_MESSAGES", false, reason);
  }
  public hide(channel: Target, reason?: string): Promise<void> {
    return this.#deny(channel, "VIEW_CHANNEL", true, reason);
  }
  public show(channel: Target, reason?: string): Promise<void> {
    return this.#deny(channel, "VIEW_CHANNEL", false, reason);
  }
  public async slowmode(
    channel: Channel,
    seconds: number,
    reason?: string,
  ): Promise<void> {
    await this.bot.helpers.editChannel(
      channel.id,
      { rateLimitPerUser: seconds },
      reason,
    );
  }
  public purge(
    channel: Channel,
    count = 100,
    userID?: string,
    reason?: string,
  ): Promise<number> {
    const author = userID ? BigInt(userID) : undefined;
    return this.#sweep(
      channel,
      count,
      (message) => !author || message.author.id === author,
      reason,
    );
  }
  public async nuke(channel: Channel, reason?: string): Promise<Channel> {
    const current = await this.bot.helpers.getChannel(channel.id);
    const replacement = await this.bot.helpers.createChannel(
      this.guildId,
      {
        name: current.name ?? "channel",
        type: current.type,
        topic: current.topic,
        bitrate: current.bitrate,
        userLimit: current.userLimit,
        rateLimitPerUser: current.rateLimitPerUser,
        position: current.position,
        permissionOverwrites: current.permissionOverwrites,
        parentId: current.parentId,
        nsfw: current.nsfw,
      },
      reason,
    );
    await this.bot.helpers.deleteChannel(channel.id, reason);
    return replacement;
  }
  public clean(
    channel: Channel,
    kind: CleanKind,
    count = 100,
    reason?: string,
  ): Promise<number> {
    return this.#sweep(channel, count, cleaners[kind], reason);
  }
  public lockAll(reason?: string): Promise<number> {
    return this.all((channel) => this.lock(channel, reason));
  }
  public unlockAll(reason?: string): Promise<number> {
    return this.all((channel) => this.unlock(channel, reason));
  }
  public hideAll(reason?: string): Promise<number> {
    return this.all((channel) => this.hide(channel, reason));
  }
  public showAll(reason?: string): Promise<number> {
    return this.all((channel) => this.show(channel, reason));
  }
  private async all(run: (channel: Channel) => Promise<void>): Promise<number> {
    const channels = await this.bot.helpers.getChannels(this.guildId);
    await Promise.all(channels.map(run));
    return channels.length;
  }
  async #sweep(
    channel: Channel,
    count: number,
    matches: (message: Message) => boolean,
    reason?: string,
  ): Promise<number> {
    let remaining = Math.max(Math.floor(count), 1);
    let deleted = 0;
    let before: bigint | undefined;
    while (remaining > 0) {
      const limit = Math.min(remaining, messagePage);
      const messages = await this.bot.helpers.getMessages(channel.id, {
        limit,
        before,
      });
      const oldest = Date.now() - bulkDeleteAge;
      const recent = messages.filter(
        ({ id }) => snowflakeToTimestamp(id) > oldest,
      );
      const ids = recent.filter(matches).map(({ id }) => id);
      if (ids.length > 1)
        await this.bot.helpers.deleteMessages(channel.id, ids, reason);
      else if (ids.length)
        await this.bot.helpers.deleteMessage(channel.id, ids[0]!, reason);
      deleted += ids.length;
      if (recent.length < limit) break;
      remaining -= limit;
      before = messages.at(-1)!.id;
    }
    return deleted;
  }
  async #deny(
    channel: Target,
    permission: PermissionStrings,
    denied: boolean,
    reason?: string,
  ): Promise<void> {
    const { id, permissionOverwrites = [] } = await this.bot.helpers.getChannel(
      idOf(channel),
    );
    const current = permissionOverwrites.find(
      (overwrite) => overwrite.id === this.guildId,
    );
    const without = (list: PermissionStrings[] = []): PermissionStrings[] =>
      list.filter((name) => name !== permission);
    const allow = denied ? without(current?.allow) : (current?.allow ?? []);
    const deny = without(current?.deny);
    if (denied) deny.push(permission);

    if (allow.length || deny.length)
      await this.bot.helpers.editChannelPermissionOverrides(
        id,
        { id: this.guildId, type: OverwriteTypes.Role, deny, allow },
        reason,
      );
    else if (current)
      await this.bot.helpers.deleteChannelPermissionOverride(
        id,
        this.guildId,
        reason,
      );
  }
}
const cleaners: Record<CleanKind, (message: Message) => boolean> = {
  bots: (message) => Boolean(message.author.bot),
  links: (message) => /https?:\/\/\S+/i.test(message.content),
  images: (message) =>
    (message.attachments ?? []).some((file) =>
      file.contentType?.startsWith("image/"),
    ),
  embeds: (message) => Boolean(message.embeds?.length),
  files: (message) => Boolean(message.attachments?.length),
};
export class Threads {
  public constructor(private readonly bot: DiscordBot) {}
  public create(
    message: Message,
    name: string,
    reason?: string,
  ): Promise<Channel> {
    return this.bot.helpers.startThreadWithMessage(
      message.channelId,
      message.id,
      { name, autoArchiveDuration: 1440 },
      reason,
    );
  }
  public async archive(
    thread: Channel,
    value = true,
    reason?: string,
  ): Promise<void> {
    await this.edit(thread, { archived: value }, reason);
  }
  public async lock(
    thread: Channel,
    value = true,
    reason?: string,
  ): Promise<void> {
    await this.edit(thread, { locked: value }, reason);
  }
  public async name(
    thread: Channel,
    value: string,
    reason?: string,
  ): Promise<void> {
    await this.edit(thread, { name: value }, reason);
  }
  public async slowmode(
    thread: Channel,
    seconds: number,
    reason?: string,
  ): Promise<void> {
    await this.edit(thread, { rateLimitPerUser: seconds }, reason);
  }
  private async edit(
    thread: Channel,
    options: ModifyChannel,
    reason?: string,
  ): Promise<void> {
    await this.bot.helpers.editChannel(thread.id, options, reason);
  }
}
export class Permissions {
  public constructor(
    private readonly client: DiscordBot,
    private readonly guildId: bigint,
  ) {}
  public async bot(permission: PermissionStrings): Promise<boolean> {
    const permissions = await getMemberPermissions(
      this.client,
      this.guildId,
      undefined,
      this.client.id,
      runtimeStats(this.client).guildObjects.get(this.guildId),
    );
    return permissions !== undefined && can(permissions, permission);
  }
  public member(member: Member, permission: PermissionStrings): boolean {
    const guild = runtimeStats(this.client).guildObjects.get(this.guildId);
    if (guild?.ownerId === member.id) return true;
    return can(
      member.permissions?.bitfield ??
        rolePermissions(member, guild?.roles, this.guildId),
      permission,
    );
  }
}
export class Settings {
  public constructor(
    private readonly bot: DiscordBot,
    private readonly guildId: bigint,
  ) {}
  public name(value: string, reason?: string) {
    return this.bot.helpers.editGuild(this.guildId, { name: value }, reason);
  }
  public icon(value: string | null, reason?: string) {
    return this.bot.helpers.editGuild(this.guildId, { icon: value }, reason);
  }
}
