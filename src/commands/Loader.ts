import { dirname, relative, resolve, sep } from "node:path";
import { readModules } from "../core/Files.ts";
import type { Cmd } from "./Cmd.ts";
import type { Registry } from "./Registry.ts";

const types = ["slash", "message", "hybrid"];
const contexts = ["both", "guild", "dms"];

export class Loader {
  readonly #registry: Registry;
  readonly #directory: string;
  #loaded = false;

  public constructor(registry: Registry, directory: string) {
    this.#registry = registry;
    this.#directory = resolve(directory);
  }

  public async load(): Promise<void> {
    if (!this.#loaded) this.add(await this.read());
  }

  public async reload(): Promise<void> {
    const commands = await this.read(true);
    this.#registry.reset();
    this.add(commands);
  }

  public async read(fresh = false): Promise<Cmd[]> {
    const modules = await readModules(this.#directory, fresh);
    return modules.flatMap(({ file, values }) => {
      if (!values.length) fail(file, "cannot export an empty array");
      const folder = relative(this.#directory, dirname(file)).split(sep)[0];
      return values.map((command) => {
        validate(command, file);
        return {
          ...command,
          category: command.category ?? (folder || "general"),
        };
      });
    });
  }

  public add(commands: readonly Cmd[]): void {
    for (const command of commands) this.#registry.add(command);
    this.#loaded = true;
  }
}

function validate(value: unknown, file: string): asserts value is Cmd {
  if (typeof value !== "object" || value === null)
    fail(file, "must export a command or command array");
  const command = value as Partial<Cmd>;
  if (!command.name?.trim()) fail(file, "has a command without a name");
  const label = `command "${command.name}"`;
  if (!command.description?.trim()) fail(file, `${label} needs a description`);
  if (typeof command.run !== "function")
    fail(file, `${label} needs a run function`);
  if (command.type && !types.includes(command.type))
    fail(file, `${label} has an invalid type`);
  if (command.context && !contexts.includes(command.context))
    fail(file, `${label} has an invalid context`);
}

function fail(file: string, issue: string): never {
  throw new TypeError(`Command file "${file}" ${issue}.`);
}
