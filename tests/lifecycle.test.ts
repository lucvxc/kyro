import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { expect } from "@std/expect";
import type { Kyro } from "../src/Kyro.ts";
import { Loader as CmpLoader } from "../src/components/Loader.ts";
import { jsk } from "../src/plugins/Jsk.ts";
import { plugin } from "../src/plugins/Plugin.ts";
import { scheduler } from "../src/plugins/Scheduler.ts";
import { emit, makeKyro, message, token, until } from "./helpers.ts";

const root = await mkdtemp(join(tmpdir(), "kyro-"));
after(() => rm(root, { recursive: true }));

const folder = async (name: string, files: Record<string, string>) => {
  const path = join(root, name);
  await mkdir(path, { recursive: true });
  for (const [file, text] of Object.entries(files))
    await writeFile(join(path, file), text);
  return path;
};
const command = (name: string) =>
  `export default { name: "${name}", description: "Test", run() {} };`;
const names = (kyro: Kyro) =>
  kyro.commands
    .values()
    .map(({ name }) => name)
    .sort();

describe("lifecycle", () => {
  test("syncing without starting still sends every command", async () => {
    const commands = await folder("sync", { "a.ts": command("filed") });
    const kyro = makeKyro({ commands });
    kyro.command({ name: "coded", description: "Test", run() {} });
    let sent: string[] = [];
    kyro.client.helpers.upsertGlobalApplicationCommands = (async (
      list: { name: string }[],
    ) => (sent = list.map(({ name }) => name))) as never;
    await kyro.syncCommands();
    await kyro.stop();
    expect(sent.sort()).toEqual(["coded", "filed"]);
  });

  test("reload keeps coded commands and picks up new files", async () => {
    const commands = await folder("reload", { "a.ts": command("one") });
    let setups = 0;
    const metrics = plugin({
      name: "metrics",
      setup(kyro) {
        setups += 1;
        kyro.services.set("metrics", {});
        kyro.command({ name: "plugged", description: "Test", run() {} });
      },
    });
    const kyro = makeKyro({ commands, plugins: [metrics] });
    kyro.command({ name: "coded", description: "Test", run() {} });
    await kyro.start();
    await writeFile(join(commands, "a.ts"), command("two"));
    await Promise.all([kyro.reload(), kyro.reload()]);
    expect(names(kyro)).toEqual(["coded", "plugged", "two"]);
    expect(setups).toBe(2);
    await kyro.stop();
  });

  test("a broken file leaves the bot running as it was", async () => {
    const commands = await folder("broken", { "a.ts": command("works") });
    const kyro = makeKyro({ commands });
    let runs = 0;
    kyro.command({
      name: "ping",
      description: "Test",
      type: "message",
      run() {
        runs += 1;
      },
    });
    await kyro.start();
    await writeFile(join(commands, "a.ts"), "export default {};");
    await expect(kyro.reload()).rejects.toThrow("without a name");
    expect(names(kyro)).toEqual(["ping", "works"]);
    emit(kyro.runtime, "messageCreate", message("!ping"));
    await until(() => runs === 1);
    await kyro.stop();
  });

  test("stops once and cannot start again", async () => {
    const calls: string[] = [];
    const kyro = makeKyro({
      onStop: () => void calls.push("onStop"),
      hooks: {
        beforeStop() {
          throw new Error("hook");
        },
        afterStop: () => void calls.push("afterStop"),
      },
    });
    await kyro.start();
    await expect(kyro.stop()).rejects.toThrow("lifecycle");
    await kyro.stop().catch(() => undefined);
    expect(calls).toEqual(["onStop", "afterStop"]);
    await expect(kyro.start()).rejects.toThrow("new instance");
  });

  test("a failed start cleans up and reports the real problem", async () => {
    let disposed = 0;
    const kyro = makeKyro({
      services: [["db", { dispose: () => (disposed += 1) }]],
    });
    kyro.client.start = async () => {
      throw new Error("bad token");
    };
    await expect(kyro.start()).rejects.toThrow("bad token");
    await kyro.stop();
    expect(disposed).toBe(1);
  });
});

describe("plugins", () => {
  test("owner tools hide the token and shut down quickly", async () => {
    const kyro = makeKyro({ plugins: [jsk], ownerIDs: ["3"] });
    const replies: string[] = [];
    kyro.client.helpers.sendMessage = (async (
      _channel: bigint,
      body: { content: string },
    ) => replies.push(body.content)) as never;
    await kyro.start();
    const say = (text: string, extra?: object) =>
      emit(kyro.runtime, "messageCreate", message(text, extra));

    say("!jsk eval 1", { author: { id: 4n, username: "other" } });
    say('!jsk eval await Promise.resolve("a b")');
    await until(() => replies.length === 1);
    say("!jsk eval ({ value: client.rest.token, id: 5n })");
    await until(() => replies.length === 2);
    say("!jsk eval const a = 2; return a * 2");
    await until(() => replies.length === 3);
    expect(replies[0]).toContain("a b");
    expect(replies[1]).toContain("[token]");
    expect(replies[1]).not.toContain(token);
    expect(replies[2]).toContain("4");

    const started = Date.now();
    say("!jsk shutdown");
    await until(() => !kyro.isReady);
    await kyro.stop();
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test("scheduled tasks survive errors and never overlap", async () => {
    let running = 0;
    let most = 0;
    let fails = 0;
    const tasks = scheduler(
      {
        name: "slow",
        every: 2,
        async run() {
          most = Math.max(most, ++running);
          await new Promise((resolve) => setTimeout(resolve, 10));
          running -= 1;
        },
      },
      {
        name: "bad",
        every: 2,
        run() {
          fails += 1;
          throw new Error("sync");
        },
      },
    );
    const kyro = makeKyro({ plugins: [tasks] });
    await kyro.start();
    await until(() => fails > 3);
    await kyro.stop();
    expect(most).toBe(1);
    const month = scheduler({ name: "month", every: 2_592_000_000, run() {} });
    await expect(makeKyro({ plugins: [month] }).start()).rejects.toThrow(
      "24 days",
    );
  });
});

describe("components", () => {
  test("the most specific component wins", async () => {
    const path = await folder("components", {
      "a.ts": 'export default { id: "ticket", run() {} };',
      "b.ts": 'export default { id: "ticket:close", run() {} };',
      "c.ts": "export default { id: /^x(\\d+)$/, run() {} };",
    });
    const loader = new CmpLoader(path);
    await loader.load();
    expect(loader.get("ticket:close:4")?.item.id).toBe("ticket:close");
    expect(loader.get("ticket:close:4")?.params).toEqual(["4"]);
    expect(loader.get("ticket:open")?.params).toEqual(["open"]);
    expect(loader.get("x12")?.params).toEqual(["12"]);
    expect(loader.get("tickets")).toBeUndefined();
  });

  test("errors get an answer and never use up someone else's cooldown", async () => {
    const components = await folder("clicks", {
      "a.ts":
        'export default { id: "mine", owner: "1", cooldown: 60, run() { throw new Error("no"); } };',
    });
    const kyro = makeKyro({ components });
    await kyro.start();
    const answers: string[] = [];
    const click = (id: bigint) =>
      emit(kyro.runtime, "interactionCreate", {
        type: 3,
        bot: kyro.client,
        user: { id },
        acknowledged: false,
        data: { customId: "mine" },
        respond: async (body: { content: string }) =>
          answers.push(body.content),
      });
    click(2n);
    await until(() => answers.length === 1);
    click(1n);
    await until(() => answers.length === 2);
    await kyro.stop();
    expect(answers).toEqual([
      "This control belongs to another user.",
      "Something went wrong.",
    ]);
  });
});
