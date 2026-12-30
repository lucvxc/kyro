import { InteractionTypes, type User } from "discordeno";
import { chain } from "../core/Chain.ts";
import {
  runtimeStats,
  type DiscordInteraction as Interaction,
  type DiscordMessage as Message,
  type DiscordRuntime,
} from "../core/Discord.ts";
import {
  FrameworkError,
  report,
  type FrameworkErrorDetails,
  type FrameworkErrorHandler,
} from "../core/Errors.ts";
import {
  noInstrumentation,
  type Instrumentation,
} from "../core/Instrumentation.ts";
import { log } from "../core/Log.ts";
import { scopeKey } from "../core/RateLimit.ts";
import type { Services } from "../core/Services.ts";
import type { WorkTracker } from "../core/Work.ts";
import { userId } from "../guild/Lookup.ts";
import { messageOptions, type MessagePolicy } from "../ui/Message.ts";
import { AutocompleteContext } from "./Autocomplete.ts";
import type { Entry } from "./Cmd.ts";
import { Context, type ContextOptions, type Reply } from "./Context.ts";
import { UserError } from "./Errors.ts";
import type { Guard } from "./Guard.ts";
import type { Middleware } from "./Middleware.ts";
import { commandPath } from "./Path.ts";
import type { Match, Registry } from "./Registry.ts";
import type { AliasLookup, PrefixResolver } from "./RouterTypes.ts";
import { Words } from "./Words.ts";

export type ErrorHandler = (
  error: unknown,
  ctx: Context,
  command: Entry,
) => void | Promise<void>;

export interface CommandReplies {
  usage?(text: string, ctx: Context): Reply | Promise<Reply>;
  error?(text: string, ctx?: Context): Reply | Promise<Reply>;
  subcommands?(
    group: string,
    commands: readonly Entry[],
    prefix: string,
    message: Message,
  ): Reply | Promise<Reply>;
}

export type AutoDefer = false | { after?: number; private?: boolean };

export interface RouterOptions {
  runtime: DiscordRuntime;
  registry: Registry;
  prefix: string | PrefixResolver;
  getAlias?: AliasLookup;
  guard: Guard;
  onError?: ErrorHandler;
  middleware?: readonly Middleware[];
  replies?: CommandReplies;
  services: Services;
  work: WorkTracker;
  onFrameworkError?: FrameworkErrorHandler;
  autoDefer?: AutoDefer;
  timeout?: number;
  messagePolicy?: MessagePolicy;
  groupMiddleware?: Readonly<Record<string, readonly Middleware[]>>;
  instrumentation?: Instrumentation;
}

const defaultTimeout = 30_000;
const defaultDefer = 2_000;

export class Router {
  readonly #options: RouterOptions;
  readonly #concurrency = new Map<string, number>();
  #attached = false;

  public constructor(options: RouterOptions) {
    this.#options = options;
  }

  public attach(): void {
    if (this.#attached) return;
    this.#options.runtime.on("interactionCreate", this.#onInteraction);
    this.#options.runtime.on("messageCreate", this.#onMessage);
    this.#attached = true;
  }

  public detach(): void {
    if (!this.#attached) return;
    this.#options.runtime.off("interactionCreate", this.#onInteraction);
    this.#options.runtime.off("messageCreate", this.#onMessage);
    this.#attached = false;
  }

  readonly #onInteraction = (interaction: Interaction): void => {
    const isCommand = interaction.type === InteractionTypes.ApplicationCommand;
    const isAutocomplete =
      interaction.type === InteractionTypes.ApplicationCommandAutocomplete;
    if (!isCommand && !isAutocomplete) return;

    const { name } = commandPath(interaction.data);
    const command = this.#options.registry.get(name, "slash");
    if (!command) return;
    this.#track(() =>
      isCommand
        ? this.#run(
            this.#context({ source: "slash", input: interaction, command }),
          )
        : this.#autocomplete(command, interaction),
    );
  };

  readonly #onMessage = (message: Message): void => {
    if (message.author.bot || message.webhookId || !message.content) return;
    this.#track(() =>
      this.#message(message).catch((cause) =>
        this.#report({
          phase: "command",
          route: "message-routing",
          cause,
          userId: message.author.id,
          guildId: message.guildId,
        }),
      ),
    );
  };

  async #autocomplete(command: Entry, interaction: Interaction): Promise<void> {
    if (!command.autocomplete) return;
    const { services, work } = this.#options;
    const ctx = new AutocompleteContext(interaction, services, work.signal);
    try {
      const choices = await command.autocomplete(ctx);
      if (!interaction.acknowledged) await ctx.respond(choices ?? []);
    } catch (cause) {
      await this.#report({
        phase: "autocomplete",
        route: command.name,
        cause,
        userId: interaction.user.id,
        guildId: interaction.guildId,
        interactionId: interaction.id,
      });
      if (!interaction.acknowledged)
        await ctx.respond([]).catch(() => undefined);
    }
  }

  async #message(message: Message): Promise<void> {
    const prefix = await this.#findPrefix(message);
    if (!prefix) return;
    const body = message.content.slice(prefix.length).trim();
    if (!body) return;

    const match =
      this.#options.registry.match(body) ??
      (await this.#findAlias(message, body));
    if (!match) return this.#replySubcommands(message, body, prefix);

    await this.#run(
      this.#context({
        source: "message",
        input: message,
        command: match.command,
        words: match.words,
        users: await this.#fetchUsers(message, match),
        prefix,
      }),
    );
  }

  async #findPrefix(message: Message): Promise<string | undefined> {
    const { prefix } = this.#options;
    const available =
      typeof prefix === "function" ? await prefix(message) : prefix;
    return [available]
      .flat()
      .filter((value) => message.content.startsWith(value))
      .sort((a, b) => b.length - a.length)[0];
  }

  async #findAlias(message: Message, body: string): Promise<Match | undefined> {
    const name = await this.#options.getAlias?.(message, body);
    const command = name && this.#options.registry.get(name, "message");
    return command ? { command, words: new Words(body).skip(1) } : undefined;
  }

  async #fetchUsers(message: Message, match: Match): Promise<User[]> {
    const args = Object.values(match.command.args ?? {});
    if (!args.some((arg) => arg.type === "user")) return [];
    const { bot } = this.#options.runtime;
    const members =
      message.guildId &&
      runtimeStats(bot).guildObjects.get(message.guildId)?.members;
    const known = new Set([
      message.author.id,
      ...(message.mentions ?? []).map((user) => user.id),
    ]);
    const ids = new Set(
      match.words.values
        .slice(0, args.length)
        .map(userId)
        .filter((id) => id !== undefined)
        .filter((id) => !known.has(id) && !(members && members.has(id))),
    );
    const users = await Promise.all(
      [...ids].map((id) => bot.helpers.getUser(id).catch(() => undefined)),
    );
    return users.filter((user) => user !== undefined) as User[];
  }

  async #replySubcommands(
    message: Message,
    body: string,
    prefix: string,
  ): Promise<void> {
    const { registry, replies, runtime, messagePolicy } = this.#options;
    const commands = registry.subs(body);
    if (commands.length < 2) return;
    const reply = replies?.subcommands
      ? await replies.subcommands(body, commands, prefix, message)
      : defaultSubs(commands, prefix);
    await runtime.bot.helpers.sendMessage(message.channelId, {
      ...messageOptions(reply, false, messagePolicy),
      messageReference: { messageId: message.id, failIfNotExists: false },
    });
  }

  #context(
    options: Pick<
      ContextOptions,
      "source" | "input" | "command" | "words" | "users" | "prefix"
    >,
  ): Context {
    const { registry, runtime, services, messagePolicy, work, timeout } =
      this.#options;
    return new Context({
      ...options,
      bot: runtime.bot,
      commands: registry.catalog,
      services,
      messagePolicy,
      signal: work.limit(options.command.timeout ?? timeout ?? defaultTimeout),
    });
  }

  async #run(ctx: Context): Promise<void> {
    const { command } = ctx;
    const release = this.#reserve(ctx);
    if (!release) {
      await this.#replyError(
        "That command is already busy. Try again shortly.",
        ctx,
      );
      return;
    }

    const { instrumentation = noInstrumentation } = this.#options;
    const span = instrumentation.start("kyro.command", {
      command: command.name,
      source: ctx.source,
      userId: ctx.author.id,
      guildId: ctx.guildId,
    });
    const timer = this.#deferLater(ctx);
    let failure: unknown;
    try {
      await chain(this.#middlewareFor(command), ctx, () => this.#execute(ctx));
    } catch (error) {
      failure = error;
      await this.#handleError(error, ctx);
    } finally {
      clearTimeout(timer);
      release();
      span.end(failure);
    }
  }

  async #execute(ctx: Context): Promise<void> {
    const { guard, replies } = this.#options;
    const blocked = await guard.check(ctx.command, ctx);
    if (blocked === null) return;
    if (blocked) return this.#replyError(blocked, ctx);

    if (ctx.issue) {
      const usage = `\`${ctx.prefix}${ctx.command.syntax}\``;
      return ctx.reply(
        (await replies?.usage?.(usage, ctx)) ?? `Usage: ${usage}`,
      );
    }
    await ctx.command.run(ctx);
  }

  async #handleError(error: unknown, ctx: Context): Promise<void> {
    const { onError } = this.#options;
    if (error instanceof UserError) {
      await this.#replyError(error.message, ctx).catch(() => undefined);
      return;
    }

    if (onError)
      await (async () => onError(error, ctx, ctx.command))().catch((cause) =>
        this.#reportCommand(cause, ctx),
      );
    if (!onError || this.#options.onFrameworkError)
      await this.#reportCommand(error, ctx);
    else log.count(`command "${ctx.command.name}" failed.`);
    if (ctx.waiting)
      await this.#replyError(
        "Something went wrong while running that command.",
        ctx,
      ).catch(() => undefined);
  }

  #middlewareFor(command: Entry): readonly Middleware[] {
    const { middleware = [], groupMiddleware = {} } = this.#options;
    const groups = new Set([command.category, command.path[0]!]);
    return [
      ...middleware,
      ...[...groups].flatMap((group) => groupMiddleware[group] ?? []),
      ...(command.middleware ?? []),
    ];
  }

  #deferLater(ctx: Context): ReturnType<typeof setTimeout> | undefined {
    const autoDefer = ctx.command.autoDefer ?? this.#options.autoDefer;
    if (!ctx.interaction || !autoDefer) return undefined;
    const options = typeof autoDefer === "object" ? autoDefer : {};
    return setTimeout(() => {
      if (!ctx.interaction?.acknowledged)
        void ctx.defer(options.private).catch(() => undefined);
    }, options.after ?? defaultDefer);
  }

  #reserve(ctx: Context): (() => void) | undefined {
    const { concurrency, name } = ctx.command;
    if (!concurrency) return () => undefined;
    const key = scopeKey(name, concurrency.scope ?? "global", {
      userId: ctx.author.id,
      guildId: ctx.guildId,
      channelId: ctx.input.channelId,
    });
    const active = this.#concurrency.get(key) ?? 0;
    if (active >= concurrency.max) return undefined;
    this.#concurrency.set(key, active + 1);
    return () => {
      const remaining = this.#concurrency.get(key)! - 1;
      if (remaining) this.#concurrency.set(key, remaining);
      else this.#concurrency.delete(key);
    };
  }

  async #replyError(message: string, ctx: Context): Promise<void> {
    const { replies } = this.#options;
    await ctx.reply((await replies?.error?.(message, ctx)) ?? message);
  }

  #reportCommand(cause: unknown, ctx: Context): Promise<void> {
    return this.#report({
      phase: "command",
      route: ctx.command.name,
      cause,
      userId: ctx.author.id,
      guildId: ctx.guildId,
      interactionId: ctx.interaction?.id,
    });
  }

  #report(details: FrameworkErrorDetails): Promise<void> {
    return report(new FrameworkError(details), this.#options.onFrameworkError);
  }

  #track(work: () => Promise<void>): void {
    if (this.#options.work.accepting)
      void this.#options.work
        .run(work)
        .catch((cause) => this.#report({ phase: "runtime", cause }));
  }
}

function defaultSubs(commands: readonly Entry[], prefix: string): string {
  return commands
    .map((command) => `**${prefix}${command.syntax}**\n${command.description}`)
    .join("\n\n")
    .slice(0, 2_000);
}
