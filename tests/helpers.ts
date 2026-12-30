import { GatewayIntents } from "discordeno";
import { Kyro, type Options } from "../src/Kyro.ts";
import { DiscordRuntime } from "../src/core/Discord.ts";

export const token = "MTIzNDU2Nzg5MDEyMzQ1Njc4.test.test";
export const appID = "123456789012345678";
export const quiet = { debug() {}, info() {}, warn() {}, error() {} };

export function makeRuntime(): DiscordRuntime {
  return new DiscordRuntime({
    token,
    applicationId: BigInt(appID),
    intents: GatewayIntents.Guilds,
  });
}

export function makeKyro(options: Partial<Options> = {}): Kyro {
  const kyro = new Kyro({
    token,
    appID,
    intents:
      GatewayIntents.Guilds |
      GatewayIntents.GuildMessages |
      GatewayIntents.DirectMessages |
      GatewayIntents.MessageContent,
    sync: "none",
    handleSignals: false,
    logger: quiet,
    ...options,
  });
  kyro.client.start = async () => {
    emit(kyro.runtime, "ready", {
      user: { id: BigInt(appID), username: "kyro" },
      guilds: [],
      shardId: 0,
    });
  };
  kyro.client.shutdown = async () => {};
  return kyro;
}

export function emit(
  runtime: DiscordRuntime,
  name: string,
  ...args: unknown[]
): void {
  const events = runtime.bot.events as Record<
    string,
    ((...args: unknown[]) => unknown) | undefined
  >;
  events[name]?.(...args);
}

export function message(content: string, extra: object = {}): object {
  return {
    id: 1n,
    channelId: 2n,
    content,
    author: { id: 3n, username: "luca", bot: false },
    mentions: [],
    ...extra,
  };
}

export async function until(check: () => boolean): Promise<void> {
  const end = Date.now() + 2_000;
  while (!check()) {
    if (Date.now() > end) throw new Error("Timed out waiting.");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
