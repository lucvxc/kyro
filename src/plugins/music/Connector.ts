import type { ShardSocketRequest } from "discordeno";
import type { Manager } from "moonlink.js";
import type { DiscordRuntime } from "../../core/Discord.ts";
import { log } from "../../core/Log.ts";

type Packet = Parameters<Manager["packetUpdate"]>[0];

export class DiscordConnector {
  public manager!: Manager;
  #runtime?: DiscordRuntime;
  #cleanup: (() => void)[] = [];

  public setManager(manager: Manager): void {
    this.manager = manager;
  }

  public listen(runtime: DiscordRuntime): void {
    this.#runtime = runtime;
    this.#cleanup.push(runtime.on("raw", this.#packet as never));
    const init = (): void =>
      run("could not start", () => this.manager.init(String(runtime.bot.id)));
    if (runtime.isReady) init();
    else this.#cleanup.push(runtime.once("ready", init));
  }

  public send(guildID: string, payload: ShardSocketRequest): void {
    const gateway = this.#runtime?.bot.gateway;
    if (!gateway) return;
    run("could not update its voice state", () =>
      gateway.sendPayload(gateway.calculateShardId(guildID), payload),
    );
  }

  public stop(): void {
    for (const clean of this.#cleanup.splice(0)) clean();
    this.#runtime = undefined;
  }

  readonly #packet = (packet: Packet): void => {
    run("could not read a voice update", () =>
      this.manager.packetUpdate(packet),
    );
  };
}

function run(problem: string, work: () => unknown): void {
  void (async () => work())().catch((error) =>
    log.error(`NodeLink ${problem}.`, error),
  );
}
