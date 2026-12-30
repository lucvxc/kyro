import {
  ApplicationCommandOptionTypes,
  ApplicationCommandTypes,
  DiscordInteractionContextType,
  type CreateApplicationCommand,
  type CreateSlashApplicationCommand,
  type DiscordApplicationIntegrationType,
} from "discordeno";
import type { Arg, ArgType, Args } from "./Arg.ts";
import type { Entry } from "./Cmd.ts";

type Option = NonNullable<CreateSlashApplicationCommand["options"]>[number];

const maxRoots = 100;
const maxOptions = 25;

const optionTypes: Record<ArgType, ApplicationCommandOptionTypes> = {
  string: ApplicationCommandOptionTypes.String,
  number: ApplicationCommandOptionTypes.Number,
  integer: ApplicationCommandOptionTypes.Integer,
  boolean: ApplicationCommandOptionTypes.Boolean,
  user: ApplicationCommandOptionTypes.User,
  role: ApplicationCommandOptionTypes.Role,
  channel: ApplicationCommandOptionTypes.Channel,
  attachment: ApplicationCommandOptionTypes.Attachment,
};

export function compileSlash(
  commands: readonly Entry[],
): CreateApplicationCommand[] {
  const roots = Map.groupBy(
    commands.filter((command) => command.type !== "message"),
    (command) => command.path[0]!,
  );
  if (roots.size > maxRoots)
    throw new Error(
      `Discord allows at most 100 slash command roots; this catalog has ${roots.size}. Group related commands under subcommands or mark guild-only commands as message commands.`,
    );
  return [...roots].map(([name, entries]) => compileRoot(name, entries));
}

function compileRoot(
  name: string,
  entries: readonly Entry[],
): CreateApplicationCommand {
  const direct = entries.find((command) => command.path.length === 1);
  if (direct && entries.length > 1) throw parentError(name);

  return {
    name,
    description: direct?.description ?? `Commands for ${name}.`,
    type: ApplicationCommandTypes.ChatInput,
    options: direct ? compileArgs(direct.args) : compileNested(name, entries),
    contexts: contexts(entries),
    integrationTypes: integrationTypes(entries),
    nameLocalizations: direct?.nameLocalizations,
    descriptionLocalizations: direct?.descriptionLocalizations,
  };
}

function compileNested(name: string, entries: readonly Entry[]): Option[] {
  const options = [...Map.groupBy(entries, (entry) => entry.path[1]!)].map(
    ([part, commands]) => {
      const direct = commands.find((command) => command.path.length === 2);
      if (!direct) return compileGroup(name, part, commands);
      if (commands.length > 1) throw parentError(`${name} ${part}`);
      return compileSubcommand(direct);
    },
  );
  return limited(name, options);
}

function compileGroup(
  root: string,
  name: string,
  commands: readonly Entry[],
): Option {
  return {
    type: ApplicationCommandOptionTypes.SubCommandGroup,
    name,
    description: `Commands for ${root} ${name}.`,
    options: limited(`${root} ${name}`, commands.map(compileSubcommand)),
  };
}

function compileSubcommand(command: Entry): Option {
  return {
    type: ApplicationCommandOptionTypes.SubCommand,
    name: command.path.at(-1)!,
    description: command.description,
    nameLocalizations: command.nameLocalizations,
    descriptionLocalizations: command.descriptionLocalizations,
    options: compileArgs(command.args),
  };
}

function compileArgs(args: Args = {}): Option[] {
  return Object.entries(args).map(([name, arg]) => compileArg(name, arg));
}

function compileArg(name: string, arg: Arg): Option {
  const read = arg.type === "string" ? String : Number;
  return {
    type: optionTypes[arg.type],
    name,
    description: arg.description ?? `Value for ${name}.`,
    required: Boolean(arg.required),
    autocomplete: arg.autocomplete,
    choices: arg.choices?.map((choice) => ({
      name: choice.name,
      value: read(choice.value),
      nameLocalizations: choice.nameLocalizations,
    })),
    nameLocalizations: arg.nameLocalizations,
    descriptionLocalizations: arg.descriptionLocalizations,
    minValue: arg.min,
    maxValue: arg.max,
    minLength: arg.minLength,
    maxLength: arg.maxLength,
    channelTypes: arg.channelTypes,
  } as Option;
}

function contexts(commands: readonly Entry[]): DiscordInteractionContextType[] {
  const inGuilds = commands.some((command) => command.context !== "dms");
  const inDMs = commands.some((command) => command.context !== "guild");
  return [
    ...(inGuilds ? [DiscordInteractionContextType.Guild] : []),
    ...(inDMs
      ? [
          DiscordInteractionContextType.BotDm,
          DiscordInteractionContextType.PrivateChannel,
        ]
      : []),
  ];
}

function integrationTypes(
  commands: readonly Entry[],
): DiscordApplicationIntegrationType[] | undefined {
  const types = new Set(
    commands.flatMap((command) => command.integrationTypes ?? []),
  );
  return types.size ? [...types] : undefined;
}

function limited(name: string, options: Option[]): Option[] {
  if (options.length > maxOptions)
    throw new Error(
      `Discord allows at most 25 subcommands in a group; "${name}" has ${options.length}.`,
    );
  return options;
}

function parentError(name: string): Error {
  return new Error(
    `Slash command "${name}" cannot be both a command and a parent of subcommands.`,
  );
}
