import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { expect } from "@std/expect";
import type { Guild } from "discordeno";
import { Cache } from "../src/core/Cache.ts";
import { Cooldown } from "../src/core/Cooldown.ts";
import { runtimeStats } from "../src/core/Discord.ts";
import { Services } from "../src/core/Services.ts";
import { deviceProperties, presence } from "../src/core/Status.ts";
import { Store } from "../src/core/Store.ts";
import { compact, fill } from "../src/core/Text.ts";
import { version } from "../src/core/Version.ts";
import { WorkTracker } from "../src/core/Work.ts";
import { duration } from "../src/ui/Time.ts";
import { emit, makeRuntime } from "./helpers.ts";

const user = { id: 9n, username: "bot" };

describe("runtime state", () => {
  test("keeps other shards' servers when a shard becomes ready", () => {
    const runtime = makeRuntime();
    runtime.bot.gateway.totalShards = 2;
    const [even, odd, gone] = [2n << 22n, 1n << 22n, 3n << 22n];

    emit(runtime, "ready", { user, guilds: [even], shardId: 0 });
    emit(runtime, "guildCreate", { id: even, memberCount: 5 });
    emit(runtime, "ready", { user, guilds: [odd, gone], shardId: 1 });
    expect(runtimeStats(runtime.bot).guildMembers.get(even)).toBe(5);
    expect(runtimeStats(runtime.bot).guilds.size).toBe(3);

    const { startedAt } = runtimeStats(runtime.bot);
    emit(runtime, "ready", { user, guilds: [odd], shardId: 1 });
    expect([...runtimeStats(runtime.bot).guilds].sort()).toEqual(
      [odd, even].sort(),
    );
    expect(runtimeStats(runtime.bot).startedAt).toBe(startedAt);
  });

  test("only exposes handlers for events something uses", () => {
    const runtime = makeRuntime();
    expect(runtime.bot.events.typingStart).toBeUndefined();
    const stop = runtime.on("typingStart", () => undefined);
    expect(runtime.bot.events.typingStart).toBeInstanceOf(Function);
    stop();
    expect(runtime.bot.events.typingStart).toBeUndefined();
    expect(runtime.bot.events.guildUnavailable).toBeInstanceOf(Function);
  });

  test("keeps cached members current", () => {
    const runtime = makeRuntime();
    const guild = { id: 1n, memberCount: 1, members: new Map() };
    emit(runtime, "guildCreate", guild as unknown as Guild);
    emit(
      runtime,
      "guildMemberAdd",
      { id: 5n, guildId: 1n, roles: [] },
      { id: 5n, username: "new" },
    );
    expect(guild.members.get(5n)?.user.username).toBe("new");
    emit(runtime, "guildMemberRemove", { id: 5n }, 1n);
    expect(guild.members.size).toBe(0);
    expect(guild.memberCount).toBe(1);
  });

  test("adds and replaces presences", () => {
    const runtime = makeRuntime();
    const guild = { id: 1n } as Guild;
    emit(runtime, "guildCreate", guild);
    for (const [id, status] of [
      [1n, "online"],
      [2n, "idle"],
      [1n, "dnd"],
    ])
      emit(runtime, "presenceUpdate", { guildId: 1n, user: { id }, status });
    expect(guild.presences?.map((entry) => String(entry.status))).toEqual([
      "dnd",
      "idle",
    ]);
  });
});

describe("core helpers", () => {
  test("package.json and deno.json agree", () => {
    const [npm, deno] = ["package.json", "deno.json"].map((name) =>
      JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8")),
    );
    expect([npm.version, deno.version]).toEqual([version, version]);
    for (const [name, range] of Object.entries(npm.dependencies))
      expect(deno.imports[name]).toBe(`npm:${name}@${range}`);
  });

  test("stores remember undefined and survive failed loads", async () => {
    let loads = 0;
    const store = new Store<string, string | undefined>({
      load(key) {
        loads += 1;
        if (key === "bad" && loads === 1) throw new Error("offline");
        return undefined;
      },
    });
    await expect(store.get("bad")).rejects.toThrow("offline");
    await store.get("bad");
    await store.get("bad");
    expect(loads).toBe(2);
  });

  test("a slow load cannot overwrite a newer value", async () => {
    const { promise, resolve } = Promise.withResolvers<number>();
    const store = new Store<string, number>({ load: () => promise });
    const loading = store.get("a");
    store.prime("a", 2);
    resolve(1);
    await loading;
    expect(await store.get("a")).toBe(2);
  });

  test("store updates run one after another", async () => {
    const store = new Store<string, number>({
      load: () => 0,
      save: () => new Promise((resolve) => setTimeout(resolve, 1)),
    });
    const add = () => store.update("a", (value) => value + 1);
    await Promise.all([add(), add(), add()]);
    expect(await store.get("a")).toBe(3);
  });

  test("the cache drops the least recently used item", () => {
    const cache = new Cache<number>({ max: 2 });
    cache.set("a", 1).set("b", 2);
    cache.get("a");
    cache.set("c", 3);
    expect([cache.get("a"), cache.get("b"), cache.get("c")]).toEqual([
      1,
      undefined,
      3,
    ]);
  });

  test("cooldowns warn once, then stay silent", () => {
    const cooldown = new Cooldown();
    expect(cooldown.check("a", 5)).toBeUndefined();
    expect(cooldown.check("a", 5)).toBe("Try again in 5s.");
    expect(cooldown.check("a", 5)).toBeNull();
    expect(cooldown.check("b", 0)).toBeUndefined();
    expect(cooldown.size).toBe(1);
  });

  test("one failing service does not block the others", async () => {
    let closed = false;
    const services = new Services([
      ["first", { dispose: () => (closed = true) }],
      [
        "second",
        {
          dispose() {
            throw new Error("stuck");
          },
        },
      ],
    ]);
    await expect(services.dispose()).rejects.toThrow(AggregateError);
    expect(closed).toBe(true);
  });

  test("work that throws straight away becomes a rejection", async () => {
    const work = new WorkTracker();
    const run = work.run(() => {
      throw new Error("sync");
    });
    await expect(run).rejects.toThrow("sync");
    expect(work.size).toBe(0);
  });

  test("text helpers", () => {
    expect(
      fill("{user} {server}", { "{user}": "{server} $&", "{server}": "x" }),
    ).toBe("{server} $& x");
    expect([999, 1_000, 999_950, 1_500_000, -2_000].map(compact)).toEqual([
      "999",
      "1k",
      "1m",
      "1.5m",
      "-2k",
    ]);
    expect(duration("1 h 30 m")).toBe(5_400_000);
    expect(duration("soon")).toBe(0);
    expect(duration("")).toBe(0);
  });

  test("a device picked for one bot does not leak into others", () => {
    expect(deviceProperties("ios")?.os).toBe("ios");
    expect(deviceProperties()).toBeUndefined();
    expect(
      presence({ activity: { type: "custom", state: "hi" } }).activities,
    ).toEqual([{ type: 4, name: "hi", state: "hi" }]);
  });
});
