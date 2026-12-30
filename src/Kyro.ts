import {
  GatewayIntents,
  type CreateGatewayManagerOptions,
  type CreateRestManagerOptions,
} from "discordeno";
import { addBuiltins, type BuiltinCommand } from "./commands/Builtins.ts";
import type { Cmd } from "./commands/Cmd.ts";
import { Guard, type PermissionResolver } from "./commands/Guard.ts";
import { Loader as CmdLoader } from "./commands/Loader.ts";
import type { Middleware } from "./commands/Middleware.ts";
import {
  Registrar,
  type SyncDiff,
  type SyncLock,
} from "./commands/Registrar.ts";
import { Registry } from "./commands/Registry.ts";
import {
  Router,
  type AutoDefer,
  type CommandReplies,
  type ErrorHandler,
} from "./commands/Router.ts";
import type { AliasLookup, PrefixResolver } from "./commands/RouterTypes.ts";
import type { ComponentMiddleware } from "./components/Cmp.ts";
import { Loader as CmpLoader } from "./components/Loader.ts";
import { Router as CmpRouter } from "./components/Router.ts";
import { validateConfig } from "./core/Config.ts";
import { Connection } from "./core/Connection.ts";
import {
  DiscordRuntime,
  runtimeStats,
  type DiscordBot,
} from "./core/Discord.ts";
import {
  FrameworkError,
  report,
  type FrameworkErrorDetails,
  type FrameworkErrorHandler,
} from "./core/Errors.ts";
import type { HealthSnapshot } from "./core/Health.ts";
import type { Instrumentation } from "./core/Instrumentation.ts";
import { log, setLogger } from "./core/Log.ts";
import type { Logger } from "./core/Logger.ts";
import type { RateLimitPolicy } from "./core/RateLimit.ts";
import { Services, type ServiceToken } from "./core/Services.ts";
import {
  deviceProperties,
  isDeviceStatus,
  presence,
  type PresenceConfig,
  type PresenceInput,
} from "./core/Status.ts";
import { version } from "./core/Version.ts";
import { WorkTracker } from "./core/Work.ts";
import type { DrizzleDB } from "./db/Drizzle.ts";
import { Loader as EvtLoader } from "./events/Loader.ts";
import { Loader as PluginLoader } from "./plugins/Loader.ts";
import { musicFor, type Music } from "./plugins/music/index.ts";
import type { Plugin } from "./plugins/Plugin.ts";
import type { MessagePolicy } from "./ui/Message.ts";

type Hook = (kyro: Kyro) => void | Promise<void>;

const messageIntents =
  GatewayIntents.GuildMessages | GatewayIntents.MessageContent;
const signals = ["SIGINT", "SIGTERM"] as const;

export interface LifecycleHooks {
  beforeLoad?(kyro: Kyro): void | Promise<void>;
  afterLoad?(kyro: Kyro): void | Promise<void>;
  beforeStart?(kyro: Kyro): void | Promise<void>;
  afterStart?(kyro: Kyro): void | Promise<void>;
  beforeStop?(kyro: Kyro): void | Promise<void>;
  afterStop?(kyro: Kyro): void | Promise<void>;
  afterReload?(kyro: Kyro): void | Promise<void>;
}

export type ClientConfig = {
  token: string;
  appID: string;
  intents: GatewayIntents;
  gateway?: Omit<CreateGatewayManagerOptions, "token" | "intents">;
  rest?: Omit<CreateRestManagerOptions, "token">;
  presence?: PresenceConfig;
};

export interface KyroConfig {
  commands?: string;
  events?: string;
  components?: string;
  cooldown?: number;
  prefix?: string | PrefixResolver;
  getAlias?: AliasLookup;
  guildID?: string;
  guilds?: readonly string[];
  sync?: "global" | "guild" | "none";
  builtins?: readonly BuiltinCommand[];
  help?: boolean;
  plugins?: (string | Plugin)[];
  middleware?: Middleware[];
  ownerIDs?: string[];
}

export interface Options extends Partial<ClientConfig>, KyroConfig {
  client?: ClientConfig;
  config?: KyroConfig;
  onError?: ErrorHandler;
  replies?: CommandReplies;
  permissions?: PermissionResolver;
  database?: DrizzleDB<any>;
  onStop?: () => void | Promise<void>;
  hooks?: LifecycleHooks;
  services?: Iterable<readonly [ServiceToken, unknown]>;
  logger?: Logger;
  onFrameworkError?: FrameworkErrorHandler;
  componentMiddleware?: readonly ComponentMiddleware[];
  rateLimit?: RateLimitPolicy;
  autoDefer?: AutoDefer;
  timeout?: number;
  shutdownTimeout?: number;
  handleSignals?: boolean;
  syncRetries?: number;
  syncLock?: SyncLock;
  messages?: MessagePolicy;
  groupMiddleware?: Readonly<Record<string, readonly Middleware[]>>;
  instrumentation?: Instrumentation;
}

export class Kyro {
  public readonly client: DiscordBot;
  public readonly commands = new Registry();
  public readonly appID: string;
  public readonly prefix: string | PrefixResolver;
  public readonly db: DrizzleDB<any> | undefined;
  public readonly ownerIDs: readonly string[];
  public readonly version = version;
  public readonly services: Services;
  public readonly signal: AbortSignal;
  public readonly runtime: DiscordRuntime;

  readonly #options: Options;
  readonly #config: KyroConfig;
  readonly #work = new WorkTracker();
  readonly #connection: Connection;
  readonly #registrar: Registrar;
  readonly #router: Router;
  readonly #cmpRouter?: CmpRouter;
  readonly #cmdLoader?: CmdLoader;
  readonly #evtLoader?: EvtLoader;
  readonly #cmpLoader?: CmpLoader;
  readonly #pluginLoader?: PluginLoader;
  #loading: Promise<void> | undefined;
  #reloading: Promise<void> | undefined;
  #ownCommands: readonly Cmd[] = [];

  public readonly ownerOnly: Middleware = async (ctx, next) => {
    if (this.ownerIDs.includes(String(ctx.author.id))) await next();
  };

  readonly #shutdown = (): void => {
    void this.stop()
      .catch((error) => {
        process.exitCode = 1;
        log.error("Shutdown failed.", error);
      })
      .finally(() => process.exit());
  };

  public constructor(options: Options) {
    validateConfig(options);
    setLogger(options.logger);
    const client = (options.client ?? options) as ClientConfig;
    const config = options.config ?? options;

    this.#options = options;
    this.#config = config;
    this.appID = client.appID;
    this.prefix = config.prefix ?? "!";
    this.db = options.database;
    this.ownerIDs = Object.freeze([...(config.ownerIDs ?? [])]);
    this.services = new Services(options.services);
    this.signal = this.#work.signal;
    this.runtime = createRuntime(client);
    this.client = this.runtime.bot;

    const shared = {
      runtime: this.runtime,
      services: this.services,
      work: this.#work,
      timeout: options.timeout,
      messagePolicy: options.messages,
      instrumentation: options.instrumentation,
    };
    this.#router = new Router({
      ...shared,
      registry: this.commands,
      prefix: this.prefix,
      getAlias: config.getAlias,
      guard: new Guard(config.cooldown, options.permissions, options.rateLimit),
      onError: options.onError,
      middleware: config.middleware,
      replies: options.replies,
      onFrameworkError: options.onFrameworkError,
      autoDefer: options.autoDefer,
      groupMiddleware: options.groupMiddleware,
    });
    this.#registrar = new Registrar({
      bot: this.client,
      guildID: config.sync === "guild" ? config.guildID : undefined,
      guilds: config.guilds,
      retries: options.syncRetries,
      lock: options.syncLock,
    });

    if (config.commands)
      this.#cmdLoader = new CmdLoader(this.commands, config.commands);
    if (config.events)
      this.#evtLoader = new EvtLoader({
        ...shared,
        directory: config.events,
        kyro: this,
        onError: options.onFrameworkError,
      });
    if (config.components) {
      this.#cmpLoader = new CmpLoader(config.components);
      this.#cmpRouter = new CmpRouter({
        ...shared,
        loader: this.#cmpLoader,
        cooldown: config.cooldown,
        middleware: options.componentMiddleware,
        onError: options.onFrameworkError,
      });
    }
    if (config.plugins?.length)
      this.#pluginLoader = new PluginLoader(
        config.plugins,
        options.onFrameworkError,
      );

    this.#connection = new Connection({
      runtime: this.runtime,
      beforeStart: () => this.#prepare(),
      afterStart: () => this.#announce(),
      beforeStop: () => this.#teardown(),
      afterStop: () => this.#dispose(),
    });
  }

  public get isReady(): boolean {
    return this.#connection.isReady;
  }

  public get music(): Music | undefined {
    return musicFor(this.client);
  }

  public async setPresence(input: PresenceInput): Promise<void> {
    if (!this.isReady)
      throw new Error("Kyro must be running before setting a presence.");
    await this.client.gateway.editBotStatus(presence(input) as never);
  }

  public command(cmd: Cmd): this {
    this.commands.add(cmd);
    return this;
  }

  public start(): Promise<void> {
    return this.#connection.start();
  }

  public stop(): Promise<void> {
    for (const signal of signals) process.off(signal, this.#shutdown);
    return this.#connection.stop();
  }

  public reload(): Promise<void> {
    if (!this.isReady)
      return Promise.reject(
        new Error("Kyro must be running before it can reload."),
      );
    return (this.#reloading ??= this.#reload().finally(
      () => (this.#reloading = undefined),
    ));
  }

  public async commandDiff(): Promise<SyncDiff[]> {
    await this.#load();
    return this.#registrar.diff(this.commands);
  }

  public async syncCommands(): Promise<void> {
    await this.#load();
    try {
      await this.#registrar.sync(this.commands);
    } catch (cause) {
      throw await this.#failure({ phase: "sync", cause });
    }
  }

  public health(): HealthSnapshot {
    const stats = runtimeStats(this.client);
    return {
      ready: this.isReady,
      uptime: stats.startedAt ? Date.now() - stats.startedAt : 0,
      commands: this.commands.size,
      events: this.#evtLoader?.size ?? 0,
      components: this.#cmpLoader?.size ?? 0,
      plugins: this.#pluginLoader?.size ?? 0,
      activeHandlers: this.#work.size,
      guilds: stats.guilds.size,
      errors: log.errors,
      lastSync: this.#registrar.lastSync,
    };
  }

  async #prepare(): Promise<void> {
    if (this.#options.handleSignals !== false)
      for (const signal of signals) process.once(signal, this.#shutdown);
    await this.#load();
    this.#checkIntents();
    log.info(
      `Loaded ${this.commands.size} command${this.commands.size === 1 ? "" : "s"}.`,
    );
    this.#attach();
    await this.#hook("afterLoad");
    await this.#hook("beforeStart");
  }

  async #announce(): Promise<void> {
    const { sync = "global" } = this.#config;
    if (sync !== "none") await this.syncCommands();
    const name = runtimeStats(this.client).user?.username ?? this.client.id;
    const mode = sync === "none" ? "sync disabled" : `${sync} commands`;
    log.info(`${name} is online (${mode}).`);
    await this.#hook("afterStart");
  }

  async #teardown(): Promise<void> {
    await settle([
      () => this.#hook("beforeStop"),
      () => this.#options.onStop?.(),
      async () => {
        this.#work.stop();
        this.#detach();
        await this.#work.drain(this.#options.shutdownTimeout);
      },
      () => this.#evtLoader?.unload(),
      () => this.#pluginLoader?.unload(this),
    ]);
  }

  async #dispose(): Promise<void> {
    for (const signal of signals) process.off(signal, this.#shutdown);
    await settle([
      () => this.services.dispose(),
      () => this.db?.close(),
      () => this.#hook("afterStop"),
    ]);
  }

  #load(): Promise<void> {
    return (this.#loading ??= (async () => {
      await this.#hook("beforeLoad");
      await this.#fill(false);
    })());
  }

  async #fill(fresh: boolean): Promise<void> {
    const [commands = [], events, components, plugins] = await Promise.all([
      this.#cmdLoader?.read(fresh),
      this.#evtLoader?.read(fresh),
      this.#cmpLoader?.read(fresh),
      this.#pluginLoader?.read(fresh),
    ]);
    if (fresh) await this.#pluginLoader?.unload(this);
    else this.#ownCommands = this.commands.values();

    const restore = this.commands.reset();
    try {
      for (const command of this.#ownCommands) this.commands.add(command);
      this.#cmdLoader?.add(commands);
      if (plugins) await this.#pluginLoader?.use(plugins, this);
      const builtins = new Set(this.#config.builtins);
      if (this.#config.help) builtins.add("help");
      addBuiltins(this.commands, this, builtins);
      this.#registrar.payloads(this.commands);
    } catch (error) {
      restore();
      throw error;
    }
    if (events) this.#evtLoader?.use(events);
    if (components) this.#cmpLoader?.use(components);
    this.commands.seal();
  }

  async #reload(): Promise<void> {
    this.#detach();
    try {
      await this.#fill(true);
    } finally {
      this.#attach();
    }
    if (this.#config.sync !== "none") await this.syncCommands();
    log.info(`Reloaded ${this.commands.size} commands.`);
    await this.#hook("afterReload");
  }

  #attach(): void {
    this.#router.attach();
    this.#cmpRouter?.attach();
  }

  #detach(): void {
    this.#router.detach();
    this.#cmpRouter?.detach();
  }

  async #hook(name: keyof LifecycleHooks): Promise<void> {
    const hook: Hook | undefined = this.#options.hooks?.[name];
    try {
      await hook?.(this);
    } catch (cause) {
      throw await this.#failure({ phase: "lifecycle", route: name, cause });
    }
  }

  async #failure(details: FrameworkErrorDetails): Promise<FrameworkError> {
    const error = new FrameworkError(details);
    if (this.#options.onFrameworkError)
      await report(error, this.#options.onFrameworkError);
    return error;
  }

  #checkIntents(): void {
    const intents = Number(this.client.gateway.intents);
    if (
      this.commands.hasGuildMessages &&
      (intents & messageIntents) !== messageIntents
    )
      throw new Error(
        "Message and hybrid commands require the GuildMessages and MessageContent intents.",
      );
    if (this.commands.hasDMs && !(intents & GatewayIntents.DirectMessages))
      throw new Error(
        "Message and hybrid DM commands require the DirectMessages intent.",
      );
  }
}

function createRuntime(client: ClientConfig): DiscordRuntime {
  const { status, activity } = client.presence ?? {};
  const isDevice = isDeviceStatus(status);
  const properties =
    deviceProperties(isDevice ? status : undefined) ??
    client.gateway?.properties;
  const initial = client.presence && {
    status: isDevice ? undefined : status,
    activity,
  };
  return new DiscordRuntime({
    token: client.token,
    applicationId: BigInt(client.appID),
    intents: client.intents,
    rest: client.rest,
    gateway: {
      ...client.gateway,
      ...(properties ? { properties } : {}),
      ...(initial
        ? { makePresence: async () => presence(initial) as never }
        : {}),
    },
  });
}

async function settle(steps: (() => void | Promise<void>)[]): Promise<void> {
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length)
    throw new AggregateError(errors, "Kyro did not shut down cleanly.");
}
