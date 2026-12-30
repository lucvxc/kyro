import { resolve } from "node:path";
import {
  FrameworkError,
  report,
  type FrameworkErrorHandler,
} from "../core/Errors.ts";
import { readModules } from "../core/Files.ts";
import { log } from "../core/Log.ts";
import type { ServiceToken } from "../core/Services.ts";
import type { Kyro } from "../Kyro.ts";
import type { Plugin } from "./Plugin.ts";

interface Loaded {
  item: Plugin;
  services: ServiceToken[];
}

export class Loader {
  readonly #items: readonly (string | Plugin)[];
  readonly #onError?: FrameworkErrorHandler;
  readonly #loaded = new Map<string, Loaded>();

  public constructor(
    items: readonly (string | Plugin)[],
    onError?: FrameworkErrorHandler,
  ) {
    this.#items = items.map((item) =>
      typeof item === "string" ? resolve(item) : item,
    );
    this.#onError = onError;
  }

  public get size(): number {
    return this.#loaded.size;
  }

  public async load(kyro: Kyro): Promise<void> {
    await this.use(await this.read(), kyro);
  }

  public async read(fresh = false): Promise<Plugin[]> {
    const plugins: Plugin[] = [];
    for (const item of this.#items) {
      if (typeof item !== "string") {
        plugins.push(item);
        continue;
      }
      for (const { file, values } of await readModules(item, fresh)) {
        if (!values.every(isPlugin))
          throw new TypeError(`Plugin file "${file}" is invalid.`);
        plugins.push(...values);
      }
    }
    return plugins;
  }

  public async use(plugins: readonly Plugin[], kyro: Kyro): Promise<void> {
    try {
      for (const item of plugins) await this.#setup(item, kyro);
    } catch (error) {
      await this.unload(kyro);
      throw error;
    }
  }

  public async unload(kyro: Kyro): Promise<void> {
    const plugins = [...this.#loaded.values()].reverse();
    this.#loaded.clear();
    for (const { item, services } of plugins) {
      const steps = [
        () => item.stop?.(kyro),
        () => kyro.services.dispose(services),
      ];
      for (const step of steps) {
        try {
          await step();
        } catch (cause) {
          await this.#report(item.name, cause);
        }
      }
    }
  }

  async #setup(item: Plugin, kyro: Kyro): Promise<void> {
    this.#check(item, kyro.version);
    const before = new Set(kyro.services.tokens);
    const added = () =>
      kyro.services.tokens.filter((token) => !before.has(token));
    try {
      await item.setup(kyro);
    } catch (cause) {
      await kyro.services.dispose(added()).catch(() => undefined);
      await this.#report(item.name, cause);
      throw cause;
    }
    this.#loaded.set(item.name, { item, services: added() });
    log.info(`Plugin "${item.name}" loaded.`);
  }

  #check(item: Plugin, version: string): void {
    if (this.#loaded.has(item.name))
      throw new Error(`Plugin "${item.name}" is already loaded.`);
    const missing = (item.requires ?? []).filter(
      (name) => !this.#loaded.has(name),
    );
    if (missing.length)
      throw new Error(
        `Plugin "${item.name}" requires earlier plugin${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}.`,
      );
    if (item.kyro && !compatible(version, item.kyro))
      throw new Error(
        `Plugin "${item.name}" requires Kyro ${item.kyro}; running ${version}.`,
      );
  }

  #report(route: string, cause: unknown): Promise<void> {
    return report(
      new FrameworkError({ phase: "plugin", route, cause }),
      this.#onError,
    );
  }
}

function isPlugin(value: unknown): value is Plugin {
  const item = value as Partial<Plugin> | null | undefined;
  return typeof item?.name === "string" && typeof item.setup === "function";
}

function compatible(version: string, range: string): boolean {
  const major = version.split(".")[0];
  const required = range.replace(/^[~^>=< ]+/, "").split(".")[0];
  return required === "*" || required === major;
}
