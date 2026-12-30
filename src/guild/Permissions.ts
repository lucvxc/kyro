import {
  BitwisePermissionFlags,
  OverwriteTypes,
  type Channel,
  type Guild,
  type Member,
  type PermissionStrings,
  type Role,
} from "discordeno";
import type { DiscordBot } from "../core/Discord.ts";

export function missingPermissions(
  permissions: bigint | undefined,
  required: readonly PermissionStrings[],
): PermissionStrings[] {
  if (permissions === undefined) return [...required];
  return required.filter((permission) => !can(permissions, permission));
}

export async function getMemberPermissions(
  bot: DiscordBot,
  guildId: bigint,
  channelId: bigint | undefined,
  userId: bigint,
  cachedGuild?: Partial<Guild> | null,
  cachedMember?: Member,
): Promise<bigint | undefined> {
  const guild: Partial<Guild> | null = cachedGuild?.roles
    ? cachedGuild
    : await bot.helpers.getGuild(guildId).catch(() => null);
  if (!guild) return undefined;
  if (guild.ownerId === userId) return BitwisePermissionFlags.ADMINISTRATOR;

  const member =
    cachedMember ??
    guild.members?.get(userId) ??
    (await bot.helpers.getMember(guildId, userId).catch(() => null));
  if (!member) return undefined;

  const permissions = rolePermissions(member, guild.roles, guildId);
  if (!channelId || can(permissions, "ADMINISTRATOR")) return permissions;

  const channel =
    guild.channels?.get(channelId) ??
    (await bot.helpers.getChannel(channelId).catch(() => null));
  return channel
    ? channelPermissions(permissions, channel, guildId, member)
    : permissions;
}

export function rolePermissions(
  member: Member,
  roles: ReadonlyMap<bigint, Role> | undefined,
  guildId: bigint,
): bigint {
  return [guildId, ...member.roles].reduce(
    (bits, id) => bits | (roles?.get(id)?.permissions.bitfield ?? 0n),
    0n,
  );
}

export function can(
  permissions: bigint,
  permission: PermissionStrings,
): boolean {
  return (
    has(permissions, BitwisePermissionFlags.ADMINISTRATOR) ||
    has(permissions, BitwisePermissionFlags[permission])
  );
}

export function permissionError(
  permissions: readonly string[],
  bot = false,
): string {
  const names = permissions.map((name) => `**${permissionName(name)}**`);
  const list = new Intl.ListFormat("en").format(names);
  const noun = names.length === 1 ? "permission" : "permissions";
  return bot
    ? `I need the ${list} ${noun} to do that.`
    : `You need the ${list} ${noun} to use this.`;
}

export function permissionName(value: string): string {
  return value
    .toLowerCase()
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function channelPermissions(
  base: bigint,
  channel: Channel,
  guildId: bigint,
  member: Member,
): bigint {
  const overwrites = channel.permissionOverwrites ?? [];
  const everyone = overwrites.filter(({ id }) => id === guildId);
  const roles = overwrites.filter(
    ({ id, type }) =>
      type === OverwriteTypes.Role &&
      id !== guildId &&
      member.roles.includes(id),
  );
  const own = overwrites.filter(
    ({ id, type }) => type === OverwriteTypes.Member && id === member.id,
  );
  return [everyone, roles, own].reduce((permissions, group) => {
    const deny = bits(group.flatMap((overwrite) => overwrite.deny ?? []));
    const allow = bits(group.flatMap((overwrite) => overwrite.allow ?? []));
    return (permissions & ~deny) | allow;
  }, base);
}

function bits(permissions: readonly PermissionStrings[]): bigint {
  return permissions.reduce(
    (value, permission) => value | BitwisePermissionFlags[permission],
    0n,
  );
}

function has(permissions: bigint, flag: bigint): boolean {
  return (permissions & flag) === flag;
}
