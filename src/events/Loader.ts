import { resolve } from "node:path";
import type { DiscordEvent, DiscordRuntime } from "../core/Discord.ts";

import { readModules } from "../core/Files.ts";
import type { Kyro } from "../Kyro.ts";
import type { WorkTracker } from "../core/Work.ts";
import {
  FrameworkError,
  report,
  type FrameworkErrorHandler,
} from "../core/Errors.ts";
import {
  noInstrumentation,
  type Instrumentation,
} from "../core/Instrumentation.ts";

export interface LoadedEvt {
  name: DiscordEvent;
  once?: boolean;
  priority?: number;
  when?(...args: unknown[]): boolean | Promise<boolean>;
  run(...args: unknown[]): void | Promise<void>;
  error?(error: unknown, ...args: unknown[]): void | Promise<void>;
}

interface Listener {
  name: DiscordEvent;
  run(...args: unknown[]): void;
}

export interface EventLoaderOptions {
  runtime: DiscordRuntime;
  directory: string;
  kyro: Kyro;
  work: WorkTracker;
  onError?: FrameworkErrorHandler;
  instrumentation?: Instrumentation;
}

export class Loader {
  readonly #options: EventLoaderOptions;
  readonly #directory: string;
  readonly #listeners: Listener[] = [];
  #loaded = false;

  public constructor(options: EventLoaderOptions) {
    this.#options = options;
    this.#directory = resolve(options.directory);
  }

  public get size(): number {
    return this.#listeners.length;
  }

  public async load(): Promise<void> {
    if (!this.#loaded) this.use(await this.read());
  }

  public async read(fresh = false): Promise<LoadedEvt[]> {
    const modules = await readModules(this.#directory, fresh);
    return modules.flatMap(({ file, values }) => {
      if (!values.length || !values.every(isEvt))
        throw new TypeError(
          `Event file "${file}" must export an event or event array.`,
        );
      return values;
    });
  }

  public use(events: readonly LoadedEvt[]): void {
    this.unload();
    const ordered = events.toSorted(
      (a, b) => (b.priority ?? 0) - (a.priority ?? 0),
    );
    for (const event of ordered) this.#listen(event);
    this.#loaded = true;
  }

  public unload(): void {
    for (const { name, run } of this.#listeners)
      this.#options.runtime.off(name, run as never);
    this.#listeners.length = 0;
    this.#loaded = false;
  }

  #listen(event: LoadedEvt): void {
    const { runtime, work } = this.#options;
    let busy = false;
    let done = false;

    const run = (...args: unknown[]): void => {
      if (done || (event.once && busy) || !work.accepting) return;
      busy = true;
      const finish = (): void => {
        done = true;
        runtime.off(event.name, run as never);
      };
      void work
        .run(() =>
          this.#run(event, args, finish).catch((error) =>
            this.#handleError(event, error, args),
          ),
        )
        .finally(() => (busy = false));
    };

    runtime.on(event.name, run as never);
    this.#listeners.push({ name: event.name, run });
  }

  async #run(
    event: LoadedEvt,
    args: unknown[],
    finish: () => void,
  ): Promise<void> {
    const { instrumentation = noInstrumentation, kyro } = this.#options;
    const span = instrumentation.start("kyro.event", { event: event.name });
    let failure: unknown;
    try {
      if (event.when && !(await event.when(...args))) return;
      if (event.once) finish();
      await event.run(...args, kyro);
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      span.end(failure);
    }
  }

  async #handleError(
    event: LoadedEvt,
    cause: unknown,
    args: unknown[],
  ): Promise<void> {
    if (event.error) {
      try {
        return await event.error(cause, ...args);
      } catch (error) {
        cause = error;
      }
    }
    await report(
      new FrameworkError({ phase: "event", route: event.name, cause }),
      this.#options.onError,
    );
  }
}

function isEvt(value: unknown): value is LoadedEvt {
  if (typeof value !== "object" || value === null) return false;
  const { name, run, priority = 0 } = value as Partial<LoadedEvt>;
  return (
    typeof name === "string" &&
    typeof run === "function" &&
    Number.isFinite(priority)
  );
}
