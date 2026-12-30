import { execFile } from "node:child_process";
import { inspect, promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { sql } from "drizzle-orm";
import type { Cmd } from "../commands/Cmd.ts";
import type { Context } from "../commands/Context.ts";
import { UserError } from "../commands/Errors.ts";
import { log } from "../core/Log.ts";
import { version } from "../core/Version.ts";
import type { Kyro } from "../Kyro.ts";
import { container } from "../ui/Container.ts";
import { embed } from "../ui/Embed.ts";
import { plugin } from "./Plugin.ts";

type Tool = Pick<Cmd, "name" | "description" | "args" | "run">;

const exec = promisify(execFile);

export const jsk = plugin({
  name: "jishaku",
  version,
  setup(kyro) {
    for (const tool of tools(kyro))
      kyro.command({
        ...tool,
        type: "message",
        meta: { help: false },
        middleware: [kyro.ownerOnly],
      });
  },
});

function tools(kyro: Kyro): Tool[] {
  return [
    {
      name: "jsk",
      description: "Show Jishaku tools",
      run: (ctx) => {
        const commands = kyro.commands.catalog.subs("jsk");
        const list = commands.map(
          (command) =>
            `**${ctx.prefix}${command.name}**\n-# ${command.description}`,
        );
        return ctx.reply(
          container()
            .accent("#5865F2")
            .text(`## Jishaku\n-# ${commands.length} owner tools available`)
            .separator()
            .text(list.join("\n\n")),
        );
      },
    },
    {
      name: "jsk ping",
      description: "Show latency",
      run: (ctx) => ctx.reply(`WebSocket: **${ctx.stats.ping}ms**`),
    },
    {
      name: "jsk uptime",
      description: "Show uptime",
      run: (ctx) => ctx.reply(`Uptime: **${uptime(ctx.stats.uptime)}**`),
    },
    {
      name: "jsk stats",
      description: "Show bot statistics",
      run: (ctx) =>
        ctx.reply(
          embed()
            .title("Kyro Stats")
            .color("#5865F2")
            .field("Guilds", String(ctx.stats.servers), true)
            .field("Users", String(ctx.stats.users), true)
            .field("Commands", String(kyro.commands.size), true)
            .field("WebSocket", `${ctx.stats.ping}ms`, true)
            .field("Uptime", uptime(ctx.stats.uptime), true),
        ),
    },
    {
      name: "jsk debug",
      description: "Show debug information",
      run: (ctx) =>
        ctx.reply(
          `Kyro **${kyro.version}**\nCommands: **${kyro.commands.size}**\nErrors: **${log.errors}**`,
        ),
    },
    {
      name: "jsk reload",
      description: "Reload Kyro files",
      run: async (ctx) => {
        await kyro.reload();
        await ctx.reply("Reloaded successfully.");
      },
    },
    {
      name: "jsk shutdown",
      description: "Stop the bot",
      run: async (ctx) => {
        await ctx.reply("Shutting down.");
        void kyro.stop().catch((error) => log.error("Shutdown failed.", error));
      },
    },
    {
      name: "jsk eval",
      description: "Evaluate JavaScript",
      args: {
        code: {
          type: "string",
          required: true,
          description: "JavaScript code",
        },
      },
      run: (ctx) =>
        show(ctx, kyro, () =>
          evaluate(readCode(ctx.string("code")!), {
            kyro,
            ctx,
            client: kyro.client,
          }),
        ),
    },
    {
      name: "jsk exec",
      description: "Run a program",
      args: {
        file: { type: "string", required: true, description: "Executable" },
        args: { type: "string", description: "Arguments" },
      },
      run: (ctx) =>
        show(ctx, kyro, async () => {
          const args = (ctx.string("args") ?? "").split(/\s+/).filter(Boolean);
          const { stdout, stderr } = await exec(ctx.string("file")!, args, {
            timeout: 5_000,
            maxBuffer: 1_048_576,
          });
          return stdout || stderr;
        }),
    },
    {
      name: "jsk sql",
      description: "Run a SQL query",
      args: {
        query: { type: "string", required: true, description: "SQL query" },
      },
      run: (ctx) => {
        const { db } = kyro;
        if (!db) throw new UserError("No Drizzle database is configured.");
        return show(ctx, kyro, () =>
          db.db.execute(sql.raw(readCode(ctx.string("query")!))),
        );
      },
    },
  ];
}

async function show(
  ctx: Context,
  kyro: Kyro,
  work: () => unknown,
): Promise<void> {
  let result: unknown;
  try {
    result = await work();
  } catch (error) {
    result = `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
  const text = typeof result === "string" ? result : inspect(result);
  const safe = text
    .replaceAll(kyro.client.rest.token, "[token]")
    .replaceAll("```", "`\u200b``");
  await ctx.reply(`\`\`\`\n${safe.slice(0, 1_800) || "No output"}\n\`\`\``);
}

function evaluate(code: string, values: Record<string, unknown>): unknown {
  const options = { timeout: 2_000 };
  const scope = { ...values, console, fetch, setTimeout, clearTimeout };
  try {
    return runInNewContext(`(async () => (${code}\n))()`, scope, options);
  } catch (error) {
    if ((error as Error).name !== "SyntaxError") throw error;
    return runInNewContext(`(async () => {${code}\n})()`, scope, options);
  }
}

function readCode(value: string): string {
  return value.match(/^```(?:\w+\n)?([\s\S]*?)```$/)?.[1]?.trim() ?? value;
}

function uptime(value: number): string {
  const seconds = Math.floor(value / 1_000);
  return `${Math.floor(seconds / 3_600)}h ${Math.floor(seconds / 60) % 60}m ${seconds % 60}s`;
}
