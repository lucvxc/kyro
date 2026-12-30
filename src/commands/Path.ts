import {
  ApplicationCommandOptionTypes,
  type InteractionDataOption,
} from "discordeno";

interface CommandData {
  name?: string;
  options?: InteractionDataOption[];
}

export function commandPath(data: CommandData | undefined): {
  name: string;
  options: InteractionDataOption[];
} {
  const names = [data?.name];
  let options = data?.options ?? [];
  while (options[0] && isGroup(options[0])) {
    names.push(options[0].name);
    options = options[0].options ?? [];
  }
  return { name: names.filter(Boolean).join(" "), options };
}

function isGroup(option: InteractionDataOption): boolean {
  return (
    option.type === ApplicationCommandOptionTypes.SubCommand ||
    option.type === ApplicationCommandOptionTypes.SubCommandGroup
  );
}
