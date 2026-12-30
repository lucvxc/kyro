import type { Guild, User } from "discordeno";
import type {
  DiscordBot,
  DiscordInteraction as Interaction,
} from "../core/Discord.ts";
import { Services, type ServiceToken } from "../core/Services.ts";
import { commandPath } from "./Path.ts";

const maxChoices = 25;

export interface Choice {
  name: string;
  value: string | number;
}

export class AutocompleteContext {
  public readonly client: DiscordBot;
  public readonly user: User;
  public readonly guild: Guild | null;
  public readonly name: string;
  public readonly value: string;

  public constructor(
    public readonly interaction: Interaction,
    public readonly services: Services = new Services(),
    public readonly signal: AbortSignal = new AbortController().signal,
  ) {
    const focused = commandPath(interaction.data).options.find(
      (option) => option.focused,
    );
    this.client = interaction.bot;
    this.user = interaction.user;
    this.guild = interaction.guildId ? interaction.guild : null;
    this.name = focused?.name ?? "";
    this.value = String(focused?.value ?? "");
  }

  public service<T>(token: ServiceToken<T>): T {
    return this.services.get(token);
  }

  public async respond(choices: readonly Choice[]): Promise<void> {
    await this.interaction.respond({ choices: choices.slice(0, maxChoices) });
  }
}
