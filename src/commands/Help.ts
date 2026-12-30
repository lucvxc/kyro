import { embed, type Embed } from "../ui/Embed.ts";
import type { Catalog } from "./Catalog.ts";
import type { Cmd, Entry } from "./Cmd.ts";
import type { Registry } from "./Registry.ts";

const maxDescription = 4_096;

export function help(registry: Registry): Cmd {
  return {
    name: "help",
    description: "Show available commands",
    type: "hybrid",
    aliases: ["h"],
    args: { command: { type: "string", description: "Command to look up" } },
    run: (ctx) => {
      const query = ctx.string("command");
      if (!query) return ctx.reply(overview(registry.catalog.visible));
      const command = registry.catalog.visible.find(query);
      return ctx.reply(
        command
          ? details(command, ctx.prefix)
          : `I couldn't find a command named "${query}".`,
      );
    },
  };
}

function overview(catalog: Catalog): Embed {
  const commands = catalog.commands.filter(({ name }) => name !== "help");
  const groups = Map.groupBy(commands, ({ category }) => category);
  const sections = catalog.categories.flatMap(({ name, label }) => {
    const names = groups.get(name)?.map((command) => `\`${command.name}\``);
    return names ? [`**${label}**\n${names.join(", ")}`] : [];
  });
  const text = sections.join("\n\n") || "No commands registered.";
  return embed({
    title: "Commands",
    description:
      text.length > maxDescription
        ? `${text.slice(0, maxDescription - 1)}…`
        : text,
    color: "#5865F2",
    footer: `${commands.length} command${commands.length === 1 ? "" : "s"}`,
  });
}

function details(command: Entry, prefix: string): Embed {
  const card = embed({
    title: command.name,
    description: command.description,
    color: "#5865F2",
  }).field("Usage", `\`${prefix}${command.syntax}\``);

  const args = Object.entries(command.args ?? {}).map(
    ([name, arg]) =>
      `\`${name}\`: ${arg.description ?? "No description"}${arg.required ? " (required)" : ""}`,
  );
  for (let index = 0; index < args.length; index += 8)
    card.field(
      index ? "\u200b" : "Arguments",
      args.slice(index, index + 8).join("\n"),
    );
  if (command.aliases.length)
    card.field(
      "Aliases",
      command.aliases.map((alias) => `\`${alias}\``).join(", "),
    );
  if (command.example) card.field("Example", `\`${command.example}\``);
  return card;
}
