import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { Options } from "../Kyro.ts";
import { builtinCommands } from "../commands/Builtins.ts";
import { isSnowflake } from "./Snowflake.ts";

export interface ConfigIssue {
  path: string;
  message: string;
}

export class ConfigurationError extends TypeError {
  public constructor(public readonly issues: readonly ConfigIssue[]) {
    super(
      `Invalid Kyro configuration:\n${issues.map((issue) => `- ${issue.path}: ${issue.message}`).join("\n")}`,
    );
    this.name = "ConfigurationError";
  }
}

export function validateConfig(options: Options): void {
  const client = options.client ?? options;
  const config = options.config ?? options;
  const issues: ConfigIssue[] = [];
  const check = (valid: boolean, path: string, message: string): void => {
    if (!valid) issues.push({ path, message });
  };

  check(Boolean(client.token?.trim()), "token", "is required");
  check(Boolean(client.appID?.trim()), "appID", "is required");
  if (client.appID?.trim())
    check(isSnowflake(client.appID), "appID", "must be a Discord snowflake");
  check(
    Boolean(client.intents),
    "intents",
    "must contain at least one gateway intent",
  );

  check(
    config.sync !== "guild" || Boolean(config.guildID),
    "guildID",
    "is required when sync is guild",
  );
  check(
    !config.guildID || isSnowflake(config.guildID),
    "guildID",
    "must be a Discord snowflake",
  );
  for (const [index, guild] of (config.guilds ?? []).entries())
    check(
      isSnowflake(guild),
      `guilds[${index}]`,
      "must be a Discord snowflake",
    );
  check(
    config.prefix === undefined || Boolean(config.prefix),
    "prefix",
    "cannot be empty",
  );
  for (const [index, command] of (config.builtins ?? []).entries())
    check(
      builtinCommands.includes(command),
      `builtins[${index}]`,
      `must be ${new Intl.ListFormat("en", { type: "disjunction" }).format(builtinCommands)}`,
    );

  check(isAmount(config.cooldown), "cooldown", "must be zero or more seconds");
  for (const field of ["timeout", "shutdownTimeout"] as const)
    check(isAmount(options[field]), field, "must be zero or more milliseconds");

  for (const field of ["commands", "events", "components"] as const) {
    const directory = config[field];
    if (!directory) continue;
    check(isAbsolute(directory), field, "must be an absolute directory");
    if (isAbsolute(directory))
      check(existsSync(directory), field, "directory does not exist");
  }

  if (issues.length) throw new ConfigurationError(issues);
}

function isAmount(value: number | undefined): boolean {
  return value === undefined || (Number.isFinite(value) && value >= 0);
}
