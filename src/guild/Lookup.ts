import type { Channel, Guild, Role, User } from "discordeno";

export function findUser(
  guild: Guild | undefined,
  value: string,
  extra: readonly User[] = [],
): User | undefined {
  const { id, name } = target(value, "@!?");
  if (id)
    return (
      extra.find((user) => user.id === id) ?? guild?.members?.get(id)?.user
    );
  const named = (user?: User): boolean => user?.username.toLowerCase() === name;
  const known = extra.find(named);
  if (known) return known;
  for (const member of guild?.members?.values() ?? [])
    if (named(member.user)) return member.user;
  return undefined;
}

export function findRole(guild: Guild, value: string): Role | undefined {
  const { id, name } = target(value, "@&");
  if (id) return guild.roles.get(id);
  return closest(
    [...guild.roles.values()].filter((role) => role.id !== guild.id),
    name,
  );
}

export function findChannel(guild: Guild, value: string): Channel | undefined {
  const { id, name } = target(value, "#");
  if (id) return guild.channels.get(id);
  return closest([...guild.channels.values()], name);
}

export function userId(value: string): bigint | undefined {
  return target(value, "@!?").id;
}

function target(value: string, prefix: string): { id?: bigint; name: string } {
  const input = value.trim();
  const id =
    input.match(new RegExp(`^<${prefix}(\\d{17,22})>$`))?.[1] ??
    input.match(/^\d{17,22}$/)?.[0];
  return {
    id: id ? BigInt(id) : undefined,
    name: input.replace(/^[@#]/, "").toLowerCase(),
  };
}

function closest<T extends { name?: string }>(
  items: T[],
  name: string,
): T | undefined {
  const match = (test: (value: string) => boolean): T[] =>
    items.filter((item) => item.name && test(item.name.toLowerCase()));
  return (
    match((value) => value === name)[0] ??
    only(match((value) => value.startsWith(name))) ??
    only(match((value) => value.includes(name)))
  );
}

function only<T>(items: T[]): T | undefined {
  return items.length === 1 ? items[0] : undefined;
}
