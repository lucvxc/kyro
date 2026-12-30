import { describe, test } from "node:test";
import { expect } from "@std/expect";
import { ApplicationCommandOptionTypes, InteractionTypes } from "discordeno";
import type { Args } from "../src/commands/Arg.ts";
import type { Cmd } from "../src/commands/Cmd.ts";
import { compileSlash } from "../src/commands/Compiler.ts";
import { UserError } from "../src/commands/Errors.ts";
import { help } from "../src/commands/Help.ts";
import { parse } from "../src/commands/Parser.ts";
import { Registrar } from "../src/commands/Registrar.ts";
import { Registry } from "../src/commands/Registry.ts";
import { Words } from "../src/commands/Words.ts";
import { log } from "../src/core/Log.ts";
import type { Options } from "../src/Kyro.ts";
import type { Embed } from "../src/ui/Embed.ts";
import { emit, makeKyro, message, until } from "./helpers.ts";

const lookup = {
  user: () => undefined,
  role: () => undefined,
  channel: () => undefined,
};
const read = (args: Args, text: string) => {
  const { values, issue } = parse(args, new Words(text), lookup);
  return issue ?? Object.fromEntries(values);
};
const make = (command: Partial<Cmd> & { name: string }): Cmd => ({
  description: "Test",
  type: "message",
  run() {},
  ...command,
});

describe("message arguments", () => {
  test("keeps apostrophes, quotes and new lines in long text", () => {
    const args: Args = { text: { type: "string", required: true } };
    for (const text of [
      "it's what I don't like",
      'log("a", "b")',
      "one\n  two",
      "C:\\new",
    ])
      expect(read(args, text)).toEqual({ text });
  });

  test("reads quoted words as one value", () => {
    const args: Args = { a: { type: "string" }, b: { type: "string" } };
    expect(read(args, '"two words" "and \\"more\\""')).toEqual({
      a: "two words",
      b: 'and "more"',
    });
  });

  test("checks choices", () => {
    const args: Args = {
      size: { type: "integer", choices: [{ name: "Big", value: 10 }] },
    };
    expect(read(args, "big")).toEqual({ size: 10 });
    expect(read(args, "10")).toEqual({ size: 10 });
    expect(read(args, "11")).toBe('Invalid integer value for "size".');
  });

  test("reads attachments without using up words", () => {
    const file = { id: 1n } as never;
    const { values } = parse(
      {
        image: { type: "attachment", required: true },
        name: { type: "string" },
      },
      new Words("my file"),
      { ...lookup, attachments: [file] },
    );
    expect(Object.fromEntries(values)).toEqual({
      image: file,
      name: "my file",
    });
  });
});

describe("slash commands", () => {
  test("rejects groups that clash with a command or are too big", () => {
    const registry = new Registry();
    registry.add(make({ name: "admin ban", type: "slash" }));
    registry.add(make({ name: "admin ban now", type: "slash" }));
    expect(() => compileSlash(registry.values())).toThrow("admin ban");

    const big = new Registry();
    for (let index = 0; index < 26; index += 1)
      big.add(make({ name: `big sub${index}`, type: "slash" }));
    expect(() => compileSlash(big.values())).toThrow("at most 25");
  });

  test("diffs only what changed, in every server", async () => {
    const registry = new Registry();
    registry.add(make({ name: "same", type: "slash" }));
    registry.add(
      make({
        name: "here",
        type: "slash",
        context: "guild",
        guilds: ["123456789012345"],
      }),
    );
    const helpers = {
      getGlobalApplicationCommands: async () => [
        {
          id: 1n,
          type: 1,
          name: "same",
          description: "Test",
          dmPermission: false,
        },
      ],
      getGuildApplicationCommands: async () => [
        { id: 2n, type: 1, name: "here", description: "Old" },
      ],
    };
    const registrar = new Registrar({ bot: { helpers } as never });
    const diff = await registrar.diff(registry);
    expect(diff.map(({ scope, updated }) => [scope, updated])).toEqual([
      ["global", []],
      ["guild:123456789012345", ["here"]],
    ]);
  });

  test("help fits every command in one embed", async () => {
    const registry = new Registry();
    for (let index = 0; index < 300; index += 1)
      registry.add(
        make({ name: `command${index}`, description: "x".repeat(100) }),
      );
    let card: Embed | undefined;
    await help(registry).run({
      prefix: "!",
      string: () => null,
      reply: async (value: Embed) => (card = value),
    } as never);
    const { description, fields } = card!.toJSON();
    expect(description!.length).toBeLessThanOrEqual(4_096);
    expect(description).toContain("command299");
    expect(fields).toBeUndefined();
  });
});

describe("message routing", () => {
  const start = async (commands: Cmd[], options: Partial<Options> = {}) => {
    const kyro = makeKyro(options);
    const replies: string[] = [];
    kyro.client.helpers.sendMessage = (async (
      _channel: bigint,
      body: { content: string },
    ) => replies.push(body.content)) as never;
    for (const command of commands) kyro.command(command);
    await kyro.start();
    const say = (content: string, extra?: object) =>
      emit(kyro.runtime, "messageCreate", message(content, extra));
    return { kyro, replies, say };
  };
  const ping = make({ name: "ping", run: (ctx) => ctx.reply("pong") });

  test("uses the longest matching prefix and ignores webhooks", async () => {
    const { kyro, replies, say } = await start([ping], {
      prefix: () => ["!", "!!"],
    });
    say("!!ping", { webhookId: 5n });
    say("!!ping");
    await until(() => replies.length > 0);
    await kyro.stop();
    expect(replies).toEqual(["pong"]);
  });

  test("looks up users by ID when they are not cached", async () => {
    const id = 223456789012345678n;
    const ban = make({
      name: "ban",
      args: { user: { type: "user", required: true } },
      run: (ctx) => ctx.reply(ctx.user("user")!.username),
    });
    const { kyro, replies, say } = await start([ban]);
    kyro.client.helpers.getUser = (async () => ({
      id,
      username: "stranger",
    })) as never;
    say(`!ban ${id}`);
    await until(() => replies.length > 0);
    await kyro.stop();
    expect(replies).toEqual(["stranger"]);
  });

  test("logs a failure once and still releases the command", async () => {
    let runs = 0;
    const boom = make({
      name: "boom",
      concurrency: { max: 1 },
      run() {
        runs += 1;
        throw new Error("boom");
      },
    });
    const { kyro, say } = await start([boom]);
    const before = log.errors;
    say("!boom");
    await until(() => log.errors > before);
    await until(() => kyro.health().activeHandlers === 0);
    expect(log.errors).toBe(before + 1);
    say("!boom");
    await until(() => runs === 2);
    await kyro.stop();
  });

  test("shows user errors", async () => {
    const no = make({
      name: "no",
      run() {
        throw new UserError("Not today.");
      },
    });
    const { kyro, replies, say } = await start([no]);
    say("!no");
    await until(() => replies.length > 0);
    await kyro.stop();
    expect(replies).toEqual(["Not today."]);
  });

  test("a deferred slash command that fails does not hang", async () => {
    const slow: Cmd = {
      name: "slow",
      description: "Slow",
      async run(ctx) {
        await ctx.defer();
        throw new Error("late");
      },
    };
    const { kyro } = await start([slow]);
    const edits: string[] = [];
    const interaction = {
      type: InteractionTypes.ApplicationCommand,
      bot: kyro.client,
      user: { id: 1n },
      channelId: 2n,
      acknowledged: false,
      data: { name: "slow" },
      async defer() {
        this.acknowledged = true;
      },
      edit: async (body: { content: string }) => edits.push(body.content),
    };
    emit(kyro.runtime, "interactionCreate", interaction);
    await until(() => edits.length > 0);
    await kyro.stop();
    expect(edits[0]).toContain("Something went wrong");
  });

  test("replies wait for a deferral that is still on its way", async () => {
    const calls: string[] = [];
    const quick: Cmd = {
      name: "quick",
      description: "Quick",
      args: { name: { type: "string" } },
      async run(ctx) {
        void ctx.defer();
        await ctx.reply(`Hi ${ctx.string("name")}`);
      },
    };
    const { kyro } = await start([quick]);
    emit(kyro.runtime, "interactionCreate", {
      type: InteractionTypes.ApplicationCommand,
      bot: kyro.client,
      user: { id: 1n },
      channelId: 2n,
      acknowledged: false,
      data: {
        name: "quick",
        options: [
          {
            name: "name",
            type: ApplicationCommandOptionTypes.String,
            value: "luca",
          },
        ],
      },
      async defer() {
        await new Promise((resolve) => setTimeout(resolve, 10));
        calls.push("defer");
      },
      edit: async (body: { content: string }) => calls.push(body.content),
      respond: async () => calls.push("respond"),
    });
    await until(() => calls.length === 2);
    await kyro.stop();
    expect(calls).toEqual(["defer", "Hi luca"]);
  });
});
