import type { DiscordRuntime } from "./Discord.ts";

type Hook = () => void | Promise<void>;

export interface ConnectionOptions {
  runtime: DiscordRuntime;
  beforeStart?: Hook;
  afterStart?: Hook;
  beforeStop?: Hook;
  afterStop?: Hook;
}

export class Connection {
  readonly #options: ConnectionOptions;
  #starting: Promise<void> | undefined;
  #stopping: Promise<void> | undefined;

  public constructor(options: ConnectionOptions) {
    this.#options = options;
  }

  public get isReady(): boolean {
    return this.#options.runtime.isReady;
  }

  public start(): Promise<void> {
    if (this.#stopping)
      return Promise.reject(
        new Error("A stopped Kyro cannot start again. Create a new instance."),
      );
    return (this.#starting ??= this.#connect());
  }

  public stop(): Promise<void> {
    return (this.#stopping ??= this.#disconnect());
  }

  async #connect(): Promise<void> {
    const { runtime, beforeStart, afterStart } = this.#options;
    try {
      await beforeStart?.();
      if (this.#stopping) return;
      await runtime.start();
      await afterStart?.();
    } catch (error) {
      this.#stopping ??= this.#close();
      await this.#stopping.catch(() => undefined);
      throw error;
    }
  }

  async #disconnect(): Promise<void> {
    await this.#starting?.catch(() => undefined);
    await this.#close();
  }

  async #close(): Promise<void> {
    const { runtime, beforeStop, afterStop } = this.#options;
    try {
      await beforeStop?.();
    } finally {
      try {
        await runtime.stop();
      } finally {
        await afterStop?.();
      }
    }
  }
}
