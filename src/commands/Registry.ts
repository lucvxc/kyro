import type { Cmd, CmdContext, CmdType, Entry } from "./Cmd.ts";
import { checkArgs } from "./Arg.ts";
import { Catalog } from "./Catalog.ts";
import { checkNames, checkTexts, commandName, isText } from "./Locale.ts";
import { Words } from "./Words.ts";
import { isSnowflake } from "../core/Snowflake.ts";
import { validateRateLimit } from "../core/RateLimit.ts";

const maxSlashDepth = 3;
const contexts = ["both", "guild", "dms"];

export interface Match {
  command: Entry;
  words: Words;
}

export class Registry {
  readonly #commands = new Map<string, Entry>();
  readonly #aliases = new Map<string, Entry>();
  #sealed = false;
  #depth = 0;
  #catalog: Catalog | undefined;

  public get size(): number {
    return this.#commands.size;
  }

  public get hasGuildMessages(): boolean {
    return this.values().some(
      (command) => command.type !== "slash" && command.context !== "dms",
    );
  }

  public get hasDMs(): boolean {
    return this.values().some(
      (command) => command.type !== "slash" && command.context !== "guild",
    );
  }

  public get catalog(): Catalog {
    return (this.#catalog ??= new Catalog(this.values()));
  }

  public add(command: Cmd): this {
    if (this.#sealed) {
      throw new Error("Commands must be added before Kyro starts.");
    }

    const path = parsePath(command.name);
    const type = command.type ?? "slash";
    const context = command.context ?? "both";
    const name = path.join(" ");
    const aliases = (command.aliases ?? [])
      .map(normalize)
      .filter((alias) => alias !== name);
    const permissions = command.permissions ?? [];
    const botPermissions = command.botPermissions ?? [];
    const guilds = [...new Set(command.guilds ?? [])].sort();
    const category = normalizeCategory(command.category ?? "general");
    const syntax = command.syntax?.trim() || makeSyntax(name, command.args);

    validate(command, path, type, aliases, context, guilds);

    this.#assertAvailable(name);

    for (const alias of aliases) this.#assertAvailable(alias);
    this.#assertScope(path[0]!, type, guilds);

    const registered = Object.freeze({
      ...command,
      name,
      path,
      type,
      context,
      aliases,
      permissions,
      botPermissions,
      guilds,
      category,
      syntax,
    });
    this.#commands.set(name, registered);
    for (const alias of aliases) this.#aliases.set(alias, registered);
    for (const value of [name, ...aliases])
      this.#depth = Math.max(this.#depth, value.split(" ").length);
    this.#catalog = undefined;
    return this;
  }

  public get(path: string, source: "slash" | "message"): Entry | undefined {
    const name = normalize(path);
    const command =
      this.#commands.get(name) ??
      (source === "message" ? this.#aliases.get(name) : undefined);
    return command?.type === "hybrid" || command?.type === source
      ? command
      : undefined;
  }

  public match(input: string): Match | undefined {
    const words = new Words(input);
    const longest = Math.min(words.length, this.#depth);
    for (let length = longest; length > 0; length -= 1) {
      const command = this.get(words.join(0, length), "message");
      if (command) return { command, words: words.skip(length) };
    }
    return undefined;
  }

  public subs(input: string): readonly Entry[] {
    const name = normalize(input);
    if (!name) return [];

    return this.values().filter(
      (command) =>
        command.type !== "slash" &&
        command.meta?.help !== false &&
        [command.name, ...command.aliases].some((path) =>
          path.startsWith(`${name} `),
        ),
    );
  }

  public values(): Entry[] {
    return [...this.#commands.values()];
  }

  public seal(): void {
    this.#sealed = true;
  }

  public reset(): () => void {
    const commands = [...this.#commands];
    const aliases = [...this.#aliases];
    const sealed = this.#sealed;
    this.#replace([], [], false);
    return () => this.#replace(commands, aliases, sealed);
  }

  #replace(
    commands: Iterable<[string, Entry]>,
    aliases: Iterable<[string, Entry]>,
    sealed: boolean,
  ): void {
    this.#commands.clear();
    this.#aliases.clear();
    for (const [name, command] of commands) this.#commands.set(name, command);
    for (const [name, command] of aliases) this.#aliases.set(name, command);
    this.#sealed = sealed;
    this.#catalog = undefined;
  }

  #assertAvailable(name: string): void {
    if (this.#commands.has(name) || this.#aliases.has(name)) {
      throw new Error(
        `The command name or alias "${name}" is already registered.`,
      );
    }
  }

  #assertScope(root: string, type: CmdType, guilds: readonly string[]): void {
    if (type === "message") return;
    const scope = guilds.join(",");
    const conflict = this.values().some(
      (command) =>
        command.type !== "message" &&
        command.path[0] === root &&
        command.guilds.join(",") !== scope,
    );
    if (conflict)
      throw new TypeError(
        `Slash command root "${root}" must use the same guild scope for every subcommand.`,
      );
  }
}

function parsePath(name: string): readonly string[] {
  const path = normalize(name).split(" ").filter(Boolean);
  ensure(path.length > 0, "A command name cannot be empty.");
  return path;
}

function normalize(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeCategory(value: string): string {
  const category = value.trim().toLowerCase();
  ensure(Boolean(category), "Command categories cannot be empty.");
  return category;
}

function makeSyntax(name: string, args: Cmd["args"]): string {
  const values = Object.entries(args ?? {}).map(([key, arg]) =>
    arg.required ? `<${key}>` : `(${key})`,
  );
  return [name, ...values].join(" ");
}

function validate(
  command: Cmd,
  path: readonly string[],
  type: CmdType,
  aliases: readonly string[],
  context: CmdContext,
  guilds: readonly string[],
): void {
  const label = `Command "${path.join(" ")}"`;
  ensure(
    typeof command.run === "function",
    `${label} requires a run function.`,
  );
  ensure(
    isText(command.description),
    "Command descriptions must contain between 1 and 100 characters.",
  );
  ensure(
    contexts.includes(context),
    'Command context must be "both", "guild", or "dms".',
  );
  checkArgs(command.args);
  checkNames(command.nameLocalizations, label);
  checkTexts(command.descriptionLocalizations, label, "descriptions");
  checkPath(path, type);
  checkAliases(aliases, type);
  checkRuntime(command);

  ensure(
    context === "guild" ||
      !(command.permissions?.length || command.botPermissions?.length),
    'Commands with permissions must use context: "guild".',
  );
  ensure(
    context === "guild" || !guilds.length,
    'Guild-scoped commands must use context: "guild".',
  );
  for (const guild of guilds)
    ensure(isSnowflake(guild), `Command guild ID "${guild}" is invalid.`);
}

function checkPath(path: readonly string[], type: CmdType): void {
  if (type === "message") return;
  ensure(
    path.length <= maxSlashDepth,
    "Slash and hybrid command paths can contain at most three parts.",
  );
  for (const part of path)
    ensure(
      commandName.test(part),
      `Slash command path part "${part}" must use 1-32 lowercase letters, numbers, hyphens, or underscores.`,
    );
}

function checkAliases(aliases: readonly string[], type: CmdType): void {
  ensure(
    type !== "slash" || !aliases.length,
    "Aliases are only supported by message and hybrid commands.",
  );
  ensure(
    new Set(aliases).size === aliases.length,
    "A command cannot contain duplicate aliases.",
  );
  ensure(aliases.every(Boolean), "Command aliases cannot be empty.");
}

function checkRuntime(command: Cmd): void {
  const { autoDefer, concurrency, rateLimit, timeout } = command;
  if (rateLimit) validateRateLimit(rateLimit);
  ensure(
    isDelay(timeout),
    "Command timeouts must be zero or positive milliseconds.",
  );
  ensure(
    typeof autoDefer !== "object" || isDelay(autoDefer.after),
    "Command auto-defer delays must be zero or positive.",
  );
  ensure(
    !concurrency || (Number.isInteger(concurrency.max) && concurrency.max >= 1),
    "Command concurrency must be a positive integer.",
  );
}

function isDelay(value: number | undefined): boolean {
  return value === undefined || (Number.isFinite(value) && value >= 0);
}

function ensure(valid: boolean, message: string): void {
  if (!valid) throw new TypeError(message);
}
