import type { Cmd } from "../commands/Cmd.ts";
import type { Context } from "../commands/Context.ts";
import type { Middleware } from "../commands/Middleware.ts";
import { Registry } from "../commands/Registry.ts";
import {
  matchId,
  owns,
  type Cmp,
  type CmpContext,
  type ComponentReply,
} from "../components/Cmp.ts";
import { chain } from "../core/Chain.ts";
import { Services, type ServiceToken } from "../core/Services.ts";
import type { MessageContent } from "../ui/Message.ts";

const argReaders = [
  "string",
  "number",
  "integer",
  "boolean",
  "user",
  "role",
  "channel",
  "attachment",
];

export interface TestCommandInput {
  source?: "slash" | "message";
  args?: Readonly<Record<string, unknown>>;
  userId?: bigint;
  guildId?: bigint;
}

export interface TestCommandResult {
  replies: readonly MessageContent[];
  command: string;
}

export interface TestComponentInput {
  userId?: bigint;
  guildId?: bigint;
  values?: readonly string[];
  fields?: Readonly<Record<string, string>>;
}

export interface TestComponentResult {
  replies: readonly ComponentReply[];
  updates: readonly ComponentReply[];
  params: readonly string[];
}

export class TestHarness {
  public readonly commands = new Registry();
  public readonly services = new Services();
  readonly #components: Cmp[] = [];

  public constructor(private readonly middleware: readonly Middleware[] = []) {}

  public command(command: Cmd): this {
    this.commands.add(command);
    return this;
  }

  public component(component: Cmp): this {
    this.#components.push(component);
    return this;
  }

  public async run(
    name: string,
    input: TestCommandInput = {},
  ): Promise<TestCommandResult> {
    const source = input.source ?? "slash";
    const command = this.commands.get(name, source);
    if (!command)
      throw new Error(`Command "${name}" is not registered for ${source}.`);

    const replies: MessageContent[] = [];
    const reply = recorder(replies);
    const read = (key: string): unknown =>
      input.args?.[key] ?? command.args?.[key]?.default ?? null;
    const ctx = {
      ...this.#base(input),
      ...Object.fromEntries(argReaders.map((reader) => [reader, read])),
      source,
      command,
      author: { id: input.userId ?? 1n },
      guildId: input.guildId,
      reply,
      editReply: reply,
      followUp: reply,
      send: (_channel: unknown, content: MessageContent) => reply(content),
    } as unknown as Context;
    await chain([...this.middleware, ...(command.middleware ?? [])], ctx, () =>
      command.run(ctx),
    );
    return { replies, command: command.name };
  }

  public async runComponent(
    id: string,
    input: TestComponentInput = {},
  ): Promise<TestComponentResult> {
    const item = this.#components.find((value) => matchId(value, id));
    if (!item) throw new Error(`Component "${id}" is not registered.`);

    const replies: ComponentReply[] = [];
    const updates: ComponentReply[] = [];
    const params = matchId(item, id)!;
    const reply = recorder(replies);
    const ctx = {
      ...this.#base(input),
      id,
      params,
      values: input.values ?? [],
      user: { id: input.userId ?? 1n },
      field: (name: string) => input.fields?.[name] ?? null,
      reply,
      private: reply,
      followUp: reply,
      update: recorder(updates),
    } as unknown as CmpContext;
    if (!(await owns(item, ctx)))
      throw new Error("Component ownership check failed.");
    await chain(item.middleware ?? [], ctx, () => item.run(ctx));
    return { replies, updates, params };
  }

  #base({ guildId }: { guildId?: bigint }): object {
    const nothing = async (): Promise<void> => undefined;
    return {
      guild: guildId ? { id: guildId } : null,
      services: this.services,
      service: <T>(token: ServiceToken<T>): T => this.services.get(token),
      signal: new AbortController().signal,
      defer: nothing,
      deferPrivate: nothing,
      deferReply: nothing,
    };
  }
}

export function createTestKyro(...commands: Cmd[]): TestHarness {
  const harness = new TestHarness();
  for (const command of commands) harness.command(command);
  return harness;
}

function recorder<T>(values: T[]): (value: T) => Promise<void> {
  return async (value) => {
    values.push(value);
  };
}
