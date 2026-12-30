import { describe, test } from "node:test";
import { expect } from "@std/expect";
import {
  BitwisePermissionFlags as Flags,
  ChannelTypes,
  OverwriteTypes,
  type Guild,
  type User,
} from "discordeno";
import { Moderation } from "../src/commands/Moderation.ts";
import { runtimeStats } from "../src/core/Discord.ts";
import { Server } from "../src/guild/Server.ts";
import { GuildStats } from "../src/guild/Stats.ts";
import { UserStats } from "../src/guild/UserStats.ts";
import { Music } from "../src/plugins/music/Music.ts";
import { emit, makeRuntime, until } from "./helpers.ts";

const role = (id: bigint, position: number, bitfield = 0n, extra = {}) => ({
  id,
  position,
  permissions: { bitfield },
  ...extra,
});

describe("channels", () => {
  const setup = (overwrite?: object) => {
    const calls: [string, unknown][] = [];
    const note =
      (name: string, pick = 1) =>
      async (...args: unknown[]) =>
        void calls.push([name, args[pick]]);
    const channel = {
      id: 5n,
      name: "staff",
      type: ChannelTypes.GuildText,
      topic: "secret",
      position: 3,
      permissionOverwrites: overwrite ? [overwrite] : [],
    };
    const bot = {
      helpers: {
        getChannel: async () => channel,
        editChannelPermissionOverrides: note("edit"),
        deleteChannelPermissionOverride: note("delete"),
        createChannel: note("create"),
        deleteChannel: note("remove", 0),
      },
    };
    return { calls, channel, server: new Server(bot as never, 1n) };
  };
  const hidden = {
    id: 1n,
    type: OverwriteTypes.Role,
    allow: [],
    deny: ["VIEW_CHANNEL"],
  };

  test("locking and unlocking keeps a private channel private", async () => {
    const { calls, channel, server } = setup(hidden);
    await server.channels.lock(channel as never);
    expect(calls[0]).toEqual([
      "edit",
      { ...hidden, deny: ["VIEW_CHANNEL", "SEND_MESSAGES"] },
    ]);
    await server.channels.unlock(channel as never);
    expect(calls[1]).toEqual(["edit", hidden]);
  });

  test("showing a channel only removes an override that is now empty", async () => {
    const { calls, channel, server } = setup(hidden);
    await server.channels.show(channel as never);
    expect(calls).toEqual([["delete", 1n]]);
    const open = setup();
    await open.server.channels.unlock(open.channel as never);
    expect(open.calls).toEqual([]);
  });

  test("nuking copies permissions and settings", async () => {
    const { calls, channel, server } = setup(hidden);
    await server.channels.nuke(channel as never);
    expect(calls[0]![0]).toBe("create");
    expect(calls[0]![1] as Record<string, unknown>).toMatchObject({
      topic: "secret",
      position: 3,
      permissionOverwrites: [hidden],
    });
    expect(calls[1]).toEqual(["remove", 5n]);
  });

  test("purging goes past 100 and skips messages Discord refuses", async () => {
    const day = 86_400_000;
    const idAt = (time: number) => BigInt(time - 1_420_070_400_000) << 22n;
    const all = Array.from({ length: 180 }, (_, index) => ({
      id: idAt(Date.now() - (index < 150 ? index * 1_000 : 20 * day + index)),
      author: { id: 1n },
    }));
    const batches: number[] = [];
    const bot = {
      helpers: {
        getMessages: async (
          _channel: bigint,
          { limit, before }: { limit: number; before?: bigint },
        ) => all.filter(({ id }) => !before || id < before).slice(0, limit),
        deleteMessages: async (_channel: bigint, ids: bigint[]) =>
          void batches.push(ids.length),
      },
    };
    const { channels } = new Server(bot as never, 1n);
    expect(await channels.purge({ id: 5n } as never, 500)).toBe(150);
    expect(batches).toEqual([100, 50]);
  });
});

describe("moderation", () => {
  const setup = () => {
    const calls: string[] = [];
    const roles = [
      role(1n, 0),
      role(10n, 10, Flags.BAN_MEMBERS | Flags.MANAGE_ROLES),
      role(11n, 5),
      role(12n, 4, 0n, { managed: true }),
      role(13n, 20),
    ];
    const members = new Map<bigint, object>([
      [2n, { id: 2n, roles: [10n] }],
      [3n, { id: 3n, roles: [10n] }],
      [4n, { id: 4n, roles: [11n, 12n] }],
      [5n, { id: 5n, roles: [13n, 11n] }],
    ]);
    const bot = {
      id: 2n,
      helpers: {
        getGuild: async () => ({ id: 1n, ownerId: 99n }),
        getRoles: async () => roles,
        async getMember(_guild: bigint, id: bigint) {
          if (!members.has(id)) throw new Error("Unknown Member");
          return members.get(id);
        },
        banMember: async (_guild: bigint, id: bigint) =>
          void calls.push(`ban ${id}`),
        removeRole: async (_guild: bigint, id: bigint, role: bigint) =>
          void calls.push(`remove ${role} from ${id}`),
        getMembers: async () => [...members.values()],
      },
    };
    const actor = { id: 3n, username: "mod", tag: "mod" } as User;
    return { calls, roles, mod: new Moderation(bot as never, 1n, actor) };
  };
  const target = (id: bigint) => ({ id }) as User;

  test("bans people who already left, but not higher members", async () => {
    const { calls, mod } = setup();
    await mod.ban(target(50n));
    await mod.ban(target(4n));
    expect(calls).toEqual(["ban 50", "ban 4"]);
    await expect(mod.ban(target(5n))).rejects.toThrow("hierarchy");
    await expect(mod.ban(target(3n))).rejects.toThrow("yourself");
  });

  test("strips only roles it may remove and returns them", async () => {
    const { calls, mod } = setup();
    const removed = await mod.strip(target(4n));
    expect(removed.map(({ id }) => id)).toEqual([11n]);
    expect(calls).toEqual(["remove 11 from 4"]);
  });

  test("checks the role before taking it from everyone", async () => {
    const { mod, roles } = setup();
    expect(await mod.stripRole(roles[2] as never)).toBe(2);
    await expect(mod.stripRole(roles[4] as never)).rejects.toThrow("too high");
  });
});

describe("stats", () => {
  test("lists feature names", () => {
    const stats = new GuildStats({
      features: ["community", "animatedIcon"],
    } as unknown as Guild);
    expect(stats.features).toEqual(["Community", "Animated Icon"]);
  });

  test("reads roles, permissions and badges", () => {
    const guild = {
      id: 1n,
      ownerId: 9n,
      roles: new Map([
        [1n, role(1n, 0)],
        [2n, role(2n, 5, Flags.BAN_MEMBERS)],
        [3n, role(3n, 1)],
      ]),
    } as unknown as Guild;
    const stats = new UserStats(
      { id: 7n, publicFlags: { bitfield: 1 << 22 } } as never,
      { id: 7n, roles: [2n, 3n] } as never,
      guild,
    );
    expect(stats.highestRole).toBe("<@&2>");
    expect(stats.permissions).toEqual(["ban members"]);
    expect(stats.badges).toEqual(["Active Developer"]);
  });

  test("knows the bot's own permissions", async () => {
    const runtime = makeRuntime();
    const { bot } = runtime;
    runtimeStats(bot).guildObjects.set(1n, {
      id: 1n,
      ownerId: 9n,
      roles: new Map([[2n, role(2n, 1, Flags.BAN_MEMBERS)]]),
      members: new Map([[bot.id, { id: bot.id, roles: [2n] }]]),
    } as unknown as Guild);
    const { permissions } = new Server(bot, 1n);
    expect(await permissions.bot("BAN_MEMBERS")).toBe(true);
    expect(await permissions.bot("KICK_MEMBERS")).toBe(false);
  });
});

describe("music", () => {
  const setup = () => {
    const runtime = makeRuntime();
    const music = new Music(runtime, {
      nodes: [{ host: "localhost", password: "test", secure: false }],
      emptyTimeout: 40,
    });
    const player = { guildId: "10", voiceChannelId: "20" };
    const destroyed: string[] = [];
    music.manager.init = (async () => music.manager) as never;
    music.manager.players.get = (() => player) as never;
    music.manager.players.has = (() => true) as never;
    music.manager.players.destroy = (async (id: string) =>
      destroyed.push(id)) as never;
    music.manager.players.destroyAll = (async () => undefined) as never;
    music.start();
    return { runtime, music, player, destroyed };
  };
  const wait = () => new Promise((resolve) => setTimeout(resolve, 80));

  test("a new song cancels the idle timer", async () => {
    const { music, player, destroyed } = setup();
    const track = { title: "Song" } as never;
    music.manager.emit("queueEnd", player as never);
    music.manager.emit("trackStart", player as never, track);
    await wait();
    expect(destroyed).toEqual([]);
    music.manager.emit("queueEnd", player as never);
    await until(() => destroyed.length === 1);
    await music.stop();
  });

  test("leaves only while the channel stays empty", async () => {
    const { runtime, music, destroyed } = setup();
    const voice = (channelId?: bigint) =>
      emit(runtime, "voiceStateUpdate", {
        guildId: 10n,
        userId: 3n,
        channelId,
      });
    voice(20n);
    voice();
    voice(20n);
    await wait();
    expect(destroyed).toEqual([]);
    voice();
    await until(() => destroyed.length === 1);
    await music.stop();
  });
});
