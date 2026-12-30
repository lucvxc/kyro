import { UserError } from "../commands/Errors.ts";
import { chain } from "../core/Chain.ts";
import { Cooldown, retryText } from "../core/Cooldown.ts";
import type {
  DiscordInteraction as Interaction,
  DiscordRuntime,
} from "../core/Discord.ts";
import {
  FrameworkError,
  report,
  type FrameworkErrorHandler,
} from "../core/Errors.ts";
import {
  noInstrumentation,
  type Instrumentation,
} from "../core/Instrumentation.ts";
import { consumeLimit, MemoryRateLimitAdapter } from "../core/RateLimit.ts";
import type { Services } from "../core/Services.ts";
import type { WorkTracker } from "../core/Work.ts";
import { missingPermissions, permissionError } from "../guild/Permissions.ts";
import type { MessagePolicy } from "../ui/Message.ts";
import {
  isComponentInteraction,
  owns,
  type Cmp,
  type ComponentMiddleware,
} from "./Cmp.ts";
import { ComponentContext } from "./Context.ts";
import type { Loader } from "./Loader.ts";

export interface ComponentRouterOptions {
  runtime: DiscordRuntime;
  loader: Loader;
  services: Services;
  work: WorkTracker;
  cooldown?: number;
  middleware?: readonly ComponentMiddleware[];
  onError?: FrameworkErrorHandler;
  timeout?: number;
  messagePolicy?: MessagePolicy;
  instrumentation?: Instrumentation;
}

export class Router {
  readonly #options: ComponentRouterOptions;
  readonly #cooldowns = new Cooldown();
  readonly #limits = new MemoryRateLimitAdapter();
  #attached = false;

  public constructor(options: ComponentRouterOptions) {
    this.#options = options;
  }

  public attach(): void {
    if (this.#attached) return;
    this.#options.runtime.on("interactionCreate", this.#onInteraction);
    this.#attached = true;
  }

  public detach(): void {
    if (!this.#attached) return;
    this.#options.runtime.off("interactionCreate", this.#onInteraction);
    this.#attached = false;
  }

  readonly #onInteraction = (interaction: Interaction): void => {
    const id = interaction.data?.customId;
    if (!id || !isComponentInteraction(interaction)) return;
    const { loader, services, work, timeout, messagePolicy } = this.#options;
    const match = loader.get(id);
    if (!match || !work.accepting) return;

    const { item, params } = match;
    const ctx = new ComponentContext(
      interaction,
      id,
      params,
      services,
      work.limit(item.timeout ?? timeout ?? 30_000),
      messagePolicy,
    );
    void work.run(() =>
      this.#run(item, ctx).catch((error) =>
        this.#handleError(item, ctx, error),
      ),
    );
  };

  async #run(item: Cmp, ctx: ComponentContext): Promise<void> {
    const blocked = await this.#check(item, ctx);
    if (blocked === null) return;
    if (blocked) return ctx.private(blocked);

    const { instrumentation = noInstrumentation, middleware = [] } =
      this.#options;
    const span = instrumentation.start("kyro.component", {
      component: String(item.id),
      userId: ctx.user.id,
      guildId: ctx.interaction.guildId,
    });
    let failure: unknown;
    try {
      await chain([...middleware, ...(item.middleware ?? [])], ctx, () =>
        item.run(ctx),
      );
    } catch (error) {
      failure = error;
      await this.#handleError(item, ctx, error);
    } finally {
      span.end(failure);
    }
  }

  async #check(
    item: Cmp,
    ctx: ComponentContext,
  ): Promise<string | null | undefined> {
    const { interaction } = ctx;
    const { guildId } = interaction;
    if (item.context === "guild" && !guildId)
      return "This component can only be used in a server.";
    if (item.context === "dms" && guildId)
      return "This component can only be used in DMs.";

    const missing = missingPermissions(
      interaction.member?.permissions?.bitfield,
      item.permissions ?? [],
    );
    if (missing.length) return permissionError(missing);
    const botMissing = missingPermissions(
      interaction.appPermissions,
      item.botPermissions ?? [],
    );
    if (botMissing.length) return permissionError(botMissing, true);
    if (!(await owns(item, ctx)))
      return "This control belongs to another user.";

    const wait = this.#cooldowns.check(
      `${item.id}:${ctx.user.id}`,
      item.cooldown ?? this.#options.cooldown ?? 0,
    );
    if (wait !== undefined || !item.rateLimit) return wait;
    const retry = await consumeLimit(
      String(item.id),
      item.rateLimit,
      { userId: ctx.user.id, guildId, channelId: interaction.channelId },
      this.#limits,
    );
    return retry > 0 ? retryText(retry) : undefined;
  }

  async #handleError(
    item: Cmp,
    ctx: ComponentContext,
    cause: unknown,
  ): Promise<void> {
    if (item.error) {
      try {
        return await item.error(cause, ctx);
      } catch (error) {
        cause = error;
      }
    }
    if (!(cause instanceof UserError)) await this.#report(item, ctx, cause);
    const message =
      cause instanceof UserError ? cause.message : "Something went wrong.";
    if (cause instanceof UserError || ctx.waiting)
      await ctx.fail(message).catch(() => undefined);
  }

  #report(item: Cmp, ctx: ComponentContext, cause: unknown): Promise<void> {
    return report(
      new FrameworkError({
        phase: "component",
        route: String(item.id),
        cause,
        userId: ctx.user.id,
        guildId: ctx.interaction.guildId,
        interactionId: ctx.interaction.id,
      }),
      this.#options.onError,
    );
  }
}
