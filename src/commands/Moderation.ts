import {
  BitwisePermissionFlags,
  type Channel,
  type Member,
  type PermissionStrings,
  type Role,
  type User,
} from "discordeno";
import type { DiscordBot } from "../core/Discord.ts";
import { can, rolePermissions } from "../guild/Permissions.ts";
import { UserError } from "./Errors.ts";

const memberPage = 1_000;

export interface ModOptions {
  reason?: string;
  deleteDays?: number;
}

interface Scope {
  guildId: bigint;
  ownerId: bigint;
  roles: Map<bigint, Role>;
  actor: Member;
  me: Member;
  target?: Member;
}

export class Moderation {
  public constructor(
    private readonly bot: DiscordBot,
    private readonly guildId: bigint | undefined,
    private readonly actor: User,
  ) {}
  public async ban(user: User, options: ModOptions = {}): Promise<void> {
    const days = options.deleteDays ?? 0;
    if (!Number.isInteger(days) || days < 0 || days > 7)
      throw new UserError("Message deletion must be between 0 and 7 days.");
    await this.#checkBan(user);
    await this.bot.helpers.banMember(
      this.guild(),
      user.id,
      { deleteMessageSeconds: days * 86_400 },
      this.reason(options),
    );
  }
  public async softban(user: User, options: ModOptions = {}): Promise<void> {
    await this.ban(user, options);
    await this.bot.helpers.unbanMember(
      this.guild(),
      user.id,
      this.reason(options),
    );
  }
  public async kick(user: User, options: ModOptions = {}): Promise<void> {
    await this.check(user, "kick", "KICK_MEMBERS");
    await this.bot.helpers.kickMember(
      this.guild(),
      user.id,
      this.reason(options),
    );
  }
  public async timeout(
    user: User,
    duration: number,
    options: ModOptions = {},
  ): Promise<void> {
    if (
      !Number.isInteger(duration) ||
      duration < 1_000 ||
      duration > 28 * 86_400_000
    )
      throw new UserError("Timeouts must be between 1 second and 28 days.");
    await this.check(user, "timeout", "MODERATE_MEMBERS");
    await this.bot.helpers.editMember(
      this.guild(),
      user.id,
      {
        communicationDisabledUntil: new Date(
          Date.now() + duration,
        ).toISOString(),
      },
      this.reason(options),
    );
  }
  public async untimeout(user: User, options: ModOptions = {}): Promise<void> {
    await this.bot.helpers.editMember(
      this.guild(),
      user.id,
      { communicationDisabledUntil: null },
      this.reason(options),
    );
  }
  public async unban(user: User, options: ModOptions = {}): Promise<void> {
    await this.bot.helpers.unbanMember(
      this.guild(),
      user.id,
      this.reason(options),
    );
  }
  public async nickname(
    user: User,
    name: string | null,
    options: ModOptions = {},
  ): Promise<void> {
    await this.check(user, "change the nickname of", "MANAGE_NICKNAMES");
    await this.bot.helpers.editMember(
      this.guild(),
      user.id,
      { nick: name },
      this.reason(options),
    );
  }
  public async role(
    user: User,
    role: Role,
    add: boolean,
    options: ModOptions = {},
  ): Promise<void> {
    const scope = await this.#scope(user);
    this.#checkRole(scope, role);
    if (user.id !== this.actor.id && user.id !== scope.ownerId)
      this.#checkMember(
        scope,
        add ? "give a role to" : "remove a role from",
        "MANAGE_ROLES",
      );
    const hasRole = scope.target!.roles.includes(role.id);
    if (add && hasRole)
      throw new UserError("That member already has that role.");
    if (!add && !hasRole)
      throw new UserError("That member does not have that role.");
    await this.bot.helpers[add ? "addRole" : "removeRole"](
      this.guild(),
      user.id,
      role.id,
      this.reason(options),
    );
  }
  public async toggleRole(
    user: User,
    role: Role,
    options: ModOptions = {},
  ): Promise<boolean> {
    const member = await this.member(user);
    const add = !member.roles.includes(role.id);
    await this.role(user, role, add, options);
    return add;
  }
  public async strip(user: User, options: ModOptions = {}): Promise<Role[]> {
    const scope = await this.#scope(user);
    this.#checkMember(scope, "remove roles from", "MANAGE_ROLES");
    const removable = scope.target!.roles.flatMap((id) => {
      const role = scope.roles.get(id);
      return role && !roleIssue(scope, role) ? [role] : [];
    });
    await Promise.all(
      removable.map((role) =>
        this.bot.helpers.removeRole(
          this.guild(),
          user.id,
          role.id,
          this.reason(options),
        ),
      ),
    );
    return removable;
  }
  public async stripRole(
    role: Role,
    options: ModOptions = {},
  ): Promise<number> {
    this.#checkRole(await this.#scope(), role);
    let removed = 0;
    let after: string | undefined;
    while (true) {
      const members = await this.bot.helpers.getMembers(this.guild(), {
        limit: memberPage,
        after,
      });
      const targets = members.filter((member) =>
        member.roles.includes(role.id),
      );
      await Promise.all(
        targets.map((member) =>
          this.bot.helpers.removeRole(
            this.guild(),
            member.id,
            role.id,
            this.reason(options),
          ),
        ),
      );
      removed += targets.length;
      if (members.length < memberPage) return removed;
      after = String(members.at(-1)!.id);
    }
  }
  public async check(
    user: User,
    action: string,
    permission: PermissionStrings,
  ): Promise<Member> {
    const scope = await this.#scope(user);
    this.#checkMember(scope, action, permission);
    return scope.target!;
  }
  public async disconnect(user: User, options: ModOptions = {}): Promise<void> {
    await this.bot.helpers.editMember(
      this.guild(),
      user.id,
      { channelId: null },
      this.reason(options),
    );
  }
  public async move(
    user: User,
    channel: Channel,
    options: ModOptions = {},
  ): Promise<void> {
    await this.bot.helpers.editMember(
      this.guild(),
      user.id,
      { channelId: channel.id },
      this.reason(options),
    );
  }
  public async deafen(
    user: User,
    value: boolean,
    options: ModOptions = {},
  ): Promise<void> {
    await this.bot.helpers.editMember(
      this.guild(),
      user.id,
      { deaf: value },
      this.reason(options),
    );
  }
  public async voiceMute(
    user: User,
    value: boolean,
    options: ModOptions = {},
  ): Promise<void> {
    await this.bot.helpers.editMember(
      this.guild(),
      user.id,
      { mute: value },
      this.reason(options),
    );
  }
  private guild(): bigint {
    if (!this.guildId)
      throw new UserError(
        "This moderation command can only be used in a server.",
      );
    return this.guildId;
  }
  private member(user: User): Promise<Member> {
    return this.bot.helpers.getMember(this.guild(), user.id).catch(() => {
      throw new UserError("That user is not a member of this server.");
    });
  }
  async #scope(user?: User): Promise<Scope> {
    const guildId = this.guild();
    const { helpers } = this.bot;
    const [guild, roles, actor, me, target] = await Promise.all([
      helpers.getGuild(guildId),
      helpers.getRoles(guildId),
      helpers.getMember(guildId, this.actor.id),
      helpers.getMember(guildId, this.bot.id),
      user && this.member(user),
    ]);
    return {
      guildId,
      ownerId: guild.ownerId,
      roles: new Map([...roles.values()].map((role) => [role.id, role])),
      actor,
      me,
      target,
    };
  }
  async #checkBan(user: User): Promise<void> {
    const isMember = await this.bot.helpers
      .getMember(this.guild(), user.id)
      .then(() => true)
      .catch(() => false);
    const scope = await this.#scope(isMember ? user : undefined);
    if (isMember) this.#checkMember(scope, "ban", "BAN_MEMBERS");
    else checkPermission(scope, "ban", "BAN_MEMBERS");
  }
  #checkMember(
    scope: Scope,
    action: string,
    permission: PermissionStrings,
  ): void {
    const target = scope.target!;
    if (target.id === this.actor.id)
      throw new UserError(`You cannot ${action} yourself.`);
    if (target.id === scope.ownerId)
      throw new UserError(`You cannot ${action} the server owner.`);
    checkPermission(scope, action, permission);
    const rank = position(scope, target);
    if (target.id === scope.me.id || rank >= position(scope, scope.me))
      throw new UserError(
        `I cannot ${action} that member because of role hierarchy.`,
      );
    if (!actorIsOwner(scope) && rank >= position(scope, scope.actor))
      throw new UserError(
        `You cannot ${action} that member because of role hierarchy.`,
      );
  }
  #checkRole(scope: Scope, role: Role): void {
    if (!can(memberBits(scope), "MANAGE_ROLES"))
      throw new UserError("I do not have permission to manage roles.");
    const issue = roleIssue(scope, role);
    if (issue) throw new UserError(issue);
  }
  private reason(options: ModOptions): string {
    return (
      options.reason?.trim() || `Moderation action by ${this.actor.tag}`
    ).slice(0, 512);
  }
}

function checkPermission(
  scope: Scope,
  action: string,
  permission: PermissionStrings,
): void {
  if (!can(memberBits(scope), permission))
    throw new UserError(`I do not have permission to ${action} members.`);
}

function roleIssue(scope: Scope, role: Role): string | undefined {
  if (role.id === scope.guildId)
    return "The everyone role cannot be assigned or removed.";
  if (role.managed) return "That role is managed by an integration.";
  if (role.position >= position(scope, scope.me))
    return "That role is too high for me to manage.";
  if (!actorIsOwner(scope) && role.position >= position(scope, scope.actor))
    return "That role is too high for you to manage.";
  return undefined;
}

function memberBits({ me, roles, guildId, ownerId }: Scope): bigint {
  return me.id === ownerId
    ? BitwisePermissionFlags.ADMINISTRATOR
    : rolePermissions(me, roles, guildId);
}

function actorIsOwner({ actor, ownerId }: Scope): boolean {
  return actor.id === ownerId;
}

function position({ roles }: Scope, member: Member): number {
  return Math.max(0, ...member.roles.map((id) => roles.get(id)?.position ?? 0));
}
