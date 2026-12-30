import { log } from "../core/Log.ts";
import type { Kyro } from "../Kyro.ts";
import { cmd, type Cmd } from "./Cmd.ts";

export function version(kyro: Kyro): Cmd {
  return cmd({
    name: "kyro version",
    description: "Show Kyro runtime information",
    type: "message",
    meta: { help: false },
    run: (ctx) =>
      ctx.reply(
        [
          `Kyro: **${kyro.version}**`,
          runtimeName(),
          `Guilds: **${ctx.stats.servers}**`,
          `Commands: **${kyro.commands.size}**`,
          `Errors: **${log.errors}**`,
        ].join("\n"),
      ),
  });
}

function runtimeName(): string {
  const { deno, bun, node } = process.versions;
  if (deno) return `Deno: **${deno}**`;
  if (bun) return `Bun: **${bun}**`;
  return `Node: **${node}**`;
}
