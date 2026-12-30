import {
  BitwisePermissionFlags,
  UserFlags,
  avatarUrl,
  bannerUrl,
  calculatePermissions,
  memberAvatarUrl,
  snowflakeToTimestamp,
  type Guild,
  type ImageFormat,
  type Member,
  type User,
} from "discordeno";
import { dominant } from "../ui/Image.ts";
import { rolePermissions } from "./Permissions.ts";

export class UserStats {
  public constructor(
    private readonly user: User,
    private readonly member: Member | null,
    private readonly guild?: Guild,
  ) {}
  public get id(): string {
    return String(this.user.id);
  }
  public get name(): string {
    return this.user.username;
  }
  public get tag(): string {
    return this.user.discriminator === "0" ? this.user.username : this.user.tag;
  }
  public get mention(): string {
    return `<@${this.user.id}>`;
  }
  public get bot(): boolean {
    return this.user.bot;
  }
  public get created(): number {
    return Math.floor(snowflakeToTimestamp(this.user.id) / 1_000);
  }
  public get joined(): number | null {
    return this.member?.joinedAt
      ? Math.floor(this.member.joinedAt / 1_000)
      : null;
  }
  public get nickname(): string | null {
    return this.member?.nick ?? null;
  }
  public get highestRole(): string | null {
    return this.roles(1)[0] ?? null;
  }
  public get inServer(): boolean {
    return this.member !== null;
  }
  public get permissions(): string[] {
    const bits = this.#permissionBits;
    return bits === undefined ? [] : calculatePermissions(bits).map(pretty);
  }
  public get badges(): string[] {
    const flags = this.user.publicFlags?.bitfield ?? 0;
    return Object.entries(UserFlags)
      .filter(([, flag]) => typeof flag === "number" && Number(flags) & flag)
      .map(([name]) => name.replace(/([a-z\d])([A-Z])/g, "$1 $2"));
  }
  public roles(limit = 50): string[] {
    const position = (id: bigint): number =>
      this.guild?.roles?.get(id)?.position ?? 0;
    return (this.member?.roles ?? [])
      .toSorted((a, b) => position(b) - position(a))
      .slice(0, limit)
      .map((id) => `<@&${id}>`);
  }
  public avatar(format: ImageFormat = "png"): string {
    return (
      (this.member?.avatar
        ? memberAvatarUrl(this.member.guildId, this.user.id, {
            avatar: this.member.avatar,
            format,
            size: 4096,
          })
        : avatarUrl(this.user.id, this.user.discriminator, {
            avatar: this.user.avatar,
            format,
            size: 4096,
          })) ?? ""
    );
  }
  public banner(format: ImageFormat = "png"): string | null {
    return this.user.banner
      ? (bannerUrl(this.user.id, {
          banner: this.user.banner,
          format,
          size: 4096,
        }) ?? null)
      : null;
  }
  public accent(source: "avatar" | "banner" = "avatar"): Promise<string> {
    return dominant(
      source === "banner" ? (this.banner() ?? this.avatar()) : this.avatar(),
    );
  }

  get #permissionBits(): bigint | undefined {
    if (!this.member) return undefined;
    if (this.member.permissions) return this.member.permissions.bitfield;
    if (!this.guild) return undefined;
    return this.guild.ownerId === this.user.id
      ? BitwisePermissionFlags.ADMINISTRATOR
      : rolePermissions(this.member, this.guild.roles, this.guild.id);
  }
}

function pretty(value: string): string {
  return value.toLowerCase().replaceAll("_", " ");
}
