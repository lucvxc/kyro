import type { PermissionStrings } from "discordeno";
import { Cooldown, retryText } from "../core/Cooldown.ts";
import {
  consumeLimit,
  MemoryRateLimitAdapter,
  validateRateLimit,
  type RateLimitPolicy,
} from "../core/RateLimit.ts";
import {
  getMemberPermissions,
  missingPermissions,
  permissionError,
} from "../guild/Permissions.ts";
import type { Entry } from "./Cmd.ts";
import type { Context } from "./Context.ts";

export type PermissionResolver = (
  ctx: Context,
  missing: readonly string[],
) => boolean | Promise<boolean>;

export class Guard {
  readonly #cooldown: number;
  readonly #permissions?: PermissionResolver;
  readonly #rateLimit?: RateLimitPolicy;
  readonly #cooldowns = new Cooldown();
  readonly #limits = new MemoryRateLimitAdapter();

  public constructor(
    cooldown = 0,
    permissions?: PermissionResolver,
    rateLimit?: RateLimitPolicy,
  ) {
    this.#cooldown = cooldown;
    this.#permissions = permissions;
    if (rateLimit) validateRateLimit(rateLimit);
    this.#rateLimit = rateLimit;
  }

  public async check(
    command: Entry,
    ctx: Context,
  ): Promise<string | null | undefined> {
    if (command.context === "guild" && !ctx.guildId)
      return "This command can only be used in a server.";
    if (command.context === "dms" && ctx.guildId)
      return "This command can only be used in DMs.";

    const missing = await missingFor(
      ctx,
      command.permissions,
      ctx.author.id,
      ctx.interaction?.member?.permissions?.bitfield,
    );
    if (missing.length && !(await this.#permissions?.(ctx, missing)))
      return permissionError(missing);

    const botMissing = await missingFor(
      ctx,
      command.botPermissions,
      ctx.client.id,
      ctx.interaction?.appPermissions,
    );
    if (botMissing.length) return permissionError(botMissing, true);

    return this.#throttle(command, ctx);
  }

  async #throttle(
    command: Entry,
    ctx: Context,
  ): Promise<string | null | undefined> {
    const policy = command.rateLimit ?? this.#rateLimit;
    if (!policy)
      return this.#cooldowns.check(
        `${command.name}:${ctx.author.id}`,
        this.#cooldown,
      );

    const retry = await consumeLimit(
      command.name,
      policy,
      {
        userId: ctx.author.id,
        guildId: ctx.guildId,
        channelId: ctx.input.channelId,
      },
      this.#limits,
    );
    return retry > 0 ? retryText(retry) : undefined;
  }
}

async function missingFor(
  ctx: Context,
  required: readonly PermissionStrings[],
  userId: bigint,
  known: bigint | undefined,
): Promise<PermissionStrings[]> {
  if (!required.length) return [];
  const { guildId } = ctx;
  if (!guildId) return missingPermissions(known, required);

  const member = userId === ctx.author.id ? ctx.message?.member : undefined;
  const read = (guild?: Context["guild"]) =>
    getMemberPermissions(
      ctx.client,
      guildId,
      ctx.channelId,
      userId,
      guild,
      member,
    );
  const missing = missingPermissions(
    known ?? (await read(ctx.guild)),
    required,
  );
  return missing.length ? missingPermissions(await read(), required) : [];
}
