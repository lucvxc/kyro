import type { Attachment, Channel, Role, User } from "discordeno";
import type { Arg, Args } from "./Arg.ts";
import type { Words } from "./Words.ts";

export interface ArgLookups {
  user(id: string): User | undefined;
  role(id: string): Role | undefined;
  channel(id: string): Channel | undefined;
  attachments?: readonly Attachment[];
}

export interface Parsed {
  values: ReadonlyMap<string, unknown>;
  issue?: string;
}

export function parse(
  args: Args | undefined,
  words: Words,
  lookup: ArgLookups,
): Parsed {
  const entries = Object.entries(args ?? {});
  const files = [...(lookup.attachments ?? [])];
  const values = new Map<string, unknown>();
  let index = 0;

  for (const [position, [name, arg]] of entries.entries()) {
    const after = entries
      .slice(position + 1)
      .filter(([, next]) => next.type !== "attachment");
    let value: unknown;
    let used = 1;

    if (arg.type === "attachment") {
      value = files.shift();
      used = 0;
    } else if (index < words.length) {
      if (arg.type === "role") {
        const needed = after.filter(([, next]) => next.required);
        const role = readRole(words, index, needed.length, lookup);
        value = role?.value;
        used = role?.used ?? 1;
      } else if (arg.type === "string" && !after.length) {
        value = words.rest(index);
        used = words.length - index;
      } else if (arg.choices) value = words.at(index);
      else value = read(arg.type, words.at(index)!, lookup);

      if (arg.choices) value = readChoice(arg, String(value));

      if (value === undefined)
        return { values, issue: `Invalid ${arg.type} value for "${name}".` };
    }

    if (value === undefined || value === "") {
      if (arg.required)
        return { values, issue: `Missing required argument "${name}".` };
      if (arg.default !== undefined) values.set(name, arg.default);
      continue;
    }

    const problem = limitIssue(arg, value);
    if (problem) return { values, issue: `Argument "${name}" ${problem}.` };
    values.set(name, value);
    index += used;
  }

  return { values };
}

function limitIssue(arg: Arg, value: unknown): string | undefined {
  if (typeof value === "number") {
    if (value < (arg.min ?? -Infinity)) return `must be at least ${arg.min}`;
    if (value > (arg.max ?? Infinity)) return `must be at most ${arg.max}`;
  }
  if (typeof value === "string") {
    if (value.length < (arg.minLength ?? 0)) return "is too short";
    if (value.length > (arg.maxLength ?? Infinity)) return "is too long";
  }
  if (arg.type === "channel" && arg.channelTypes?.length)
    if (!arg.channelTypes.includes((value as Channel).type))
      return "is the wrong kind of channel";
  return undefined;
}

function readChoice(arg: Arg, value: string): string | number | undefined {
  const name = value.toLowerCase();
  const choice = arg.choices!.find(
    (item) =>
      String(item.value).toLowerCase() === name ||
      item.name.toLowerCase() === name,
  );
  if (!choice) return undefined;
  return arg.type === "string" ? String(choice.value) : Number(choice.value);
}

function readRole(
  words: Words,
  index: number,
  remaining: number,
  lookup: ArgLookups,
): { value: Role; used: number } | undefined {
  for (let used = words.length - index - remaining; used > 0; used -= 1) {
    const value = lookup.role(words.join(index, index + used));
    if (value) return { value, used };
  }
  return undefined;
}

function read(type: Arg["type"], word: string, lookup: ArgLookups): unknown {
  switch (type) {
    case "string":
      return word;
    case "number":
      return Number.isFinite(Number(word)) ? Number(word) : undefined;
    case "integer":
      return Number.isSafeInteger(Number(word)) ? Number(word) : undefined;
    case "boolean":
      return readBoolean(word.toLowerCase());
    case "user":
      return lookup.user(word);
    case "channel":
      return lookup.channel(word);
    default:
      return undefined;
  }
}

function readBoolean(value: string): boolean | undefined {
  if (["true", "yes", "on", "1"].includes(value)) return true;
  if (["false", "no", "off", "0"].includes(value)) return false;
  return undefined;
}
