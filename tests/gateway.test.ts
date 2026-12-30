import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { expect } from "@std/expect";
import { GatewayIntents } from "discordeno";
import { Kyro } from "../src/Kyro.ts";
import { appID, quiet, token, until } from "./helpers.ts";

const guildId = "323456789012345678";
const channelId = "423456789012345678";
const user = { id: appID, username: "kyro", discriminator: "0" };
const author = {
  id: "523456789012345678",
  username: "luca",
  discriminator: "0",
};

interface Call {
  route: string;
  body: Record<string, unknown> | Record<string, unknown>[];
}

function fakeDiscord() {
  const calls: Call[] = [];
  let sequence = 0;
  let socket: WebSocket;
  const send = (t: string, d: object) =>
    socket.send(JSON.stringify({ op: 0, s: (sequence += 1), t, d }));

  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen() {} },
    async (request) => {
      if (request.headers.get("upgrade") === "websocket") {
        const { socket: opened, response } = Deno.upgradeWebSocket(request);
        socket = opened;
        socket.onopen = () =>
          socket.send(
            JSON.stringify({ op: 10, d: { heartbeat_interval: 45_000 } }),
          );
        socket.onmessage = ({ data }) => {
          const { op } = JSON.parse(data);
          if (op === 1) socket.send(JSON.stringify({ op: 11 }));
          if (op !== 2) return;
          send("READY", {
            v: 10,
            user,
            guilds: [{ id: guildId, unavailable: true }],
            session_id: "s",
            resume_gateway_url: `ws://127.0.0.1:${server.addr.port}`,
            shard: [0, 1],
            application: { id: appID, flags: 0 },
          });
        };
        return response;
      }
      const text = await request.text();
      const body = text ? JSON.parse(text) : {};
      const route = `${request.method} ${new URL(request.url).pathname}`;
      calls.push({ route, body });
      if (route.startsWith("PUT"))
        return Response.json(
          body.map((command: object, index: number) => ({
            ...command,
            id: String(index + 1),
            application_id: appID,
            version: "1",
          })),
        );
      return Response.json({ id: "9", channel_id: channelId, author: user });
    },
  );
  return { calls, send, server, url: `127.0.0.1:${server.addr.port}` };
}

test("runs against a real socket and HTTP server", async () => {
  const root = await mkdtemp(join(tmpdir(), "kyro-gateway-"));
  const commands = join(root, "commands");
  await mkdir(commands);
  await writeFile(
    join(commands, "say.ts"),
    `export default {
      name: "say",
      description: "Say something",
      type: "hybrid",
      args: { text: { type: "string", required: true } },
      run: (ctx) => ctx.reply(ctx.string("text")),
    };`,
  );
  const discord = fakeDiscord();
  const kyro = new Kyro({
    token,
    appID,
    commands,
    intents:
      GatewayIntents.Guilds |
      GatewayIntents.GuildMessages |
      GatewayIntents.DirectMessages |
      GatewayIntents.MessageContent,
    handleSignals: false,
    logger: quiet,
    rest: { proxy: { baseUrl: `http://${discord.url}`, authorization: "" } },
    gateway: {
      url: `ws://${discord.url}`,
      connection: {
        url: `ws://${discord.url}`,
        shards: 1,
        sessionStartLimit: {
          total: 1_000,
          remaining: 1_000,
          resetAfter: 0,
          maxConcurrency: 1,
        },
      },
    } as never,
  });

  try {
    await kyro.start();
    const sync = discord.calls.find(({ route }) => route.startsWith("PUT"));
    expect(sync?.route).toContain(`/applications/${appID}/commands`);
    expect(sync?.body).toMatchObject([{ name: "say" }]);

    discord.send("GUILD_CREATE", {
      id: guildId,
      name: "Blur",
      owner_id: author.id,
      member_count: 12,
      roles: [],
      channels: [],
      emojis: [],
      features: ["COMMUNITY"],
      members: [],
      voice_states: [],
      presences: [],
    });
    discord.send("TYPING_START", { channel_id: channelId, user_id: author.id });
    discord.send("MESSAGE_CREATE", {
      id: "623456789012345678",
      channel_id: channelId,
      guild_id: guildId,
      author,
      content: '!say it\'s "working"',
      timestamp: new Date().toISOString(),
      mentions: [],
      attachments: [],
      embeds: [],
    });
    const replies = () =>
      discord.calls.filter(({ route }) => route.startsWith("POST"));
    await until(() => replies().length > 0);
    expect(replies()[0]?.body).toMatchObject({ content: 'it\'s "working"' });

    discord.send("INTERACTION_CREATE", {
      id: "723456789012345678",
      application_id: appID,
      type: 2,
      token: "interaction",
      version: 1,
      channel_id: channelId,
      user: author,
      data: {
        id: "1",
        name: "say",
        type: 1,
        options: [{ name: "text", type: 3, value: "slash" }],
      },
    });
    await until(() => replies().length > 1);
    expect(replies()[1]?.body).toMatchObject({
      type: 4,
      data: { content: "slash" },
    });
    expect(kyro.health()).toMatchObject({ ready: true, guilds: 1, errors: 0 });
  } finally {
    await kyro.stop();
    await discord.server.shutdown();
    await rm(root, { recursive: true });
  }
});
