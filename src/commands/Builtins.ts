import type { Kyro } from "../Kyro.ts";
import { help } from "./Help.ts";
import { reload } from "./Reload.ts";
import type { Registry } from "./Registry.ts";
import { version } from "./Version.ts";

export const builtinCommands = ["help", "reload", "version"] as const;
export type BuiltinCommand = (typeof builtinCommands)[number];

export function addBuiltins(
  registry: Registry,
  kyro: Kyro,
  commands: Iterable<BuiltinCommand>,
): void {
  const make = {
    help: () => help(registry),
    reload: () => reload(kyro),
    version: () => version(kyro),
  };
  const names = new Set(registry.values().map((command) => command.name));
  for (const name of new Set(commands)) {
    const command = make[name]();
    if (!names.has(command.name)) registry.add(command);
  }
}
