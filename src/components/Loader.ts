import { resolve } from "node:path";
import { readModules } from "../core/Files.ts";
import { assertCmp, matchId, type Cmp } from "./Cmp.ts";

export interface CmpMatch {
  item: Cmp;
  params: string[];
}

export class Loader {
  readonly #directory: string;
  #items: readonly Cmp[] = [];
  #loaded = false;

  public constructor(directory: string) {
    this.#directory = resolve(directory);
  }

  public get size(): number {
    return this.#items.length;
  }

  public async load(): Promise<void> {
    if (!this.#loaded) this.use(await this.read());
  }

  public async reload(): Promise<void> {
    this.use(await this.read(true));
  }

  public async read(fresh = false): Promise<Cmp[]> {
    const modules = await readModules(this.#directory, fresh);
    const items = modules.flatMap(({ file, values }) =>
      values.map((value) => {
        assertFile(value, file);
        return value;
      }),
    );
    const ids = new Set<string>();
    for (const { id } of items) {
      if (ids.has(String(id)))
        throw new Error(`Duplicate component id "${id}".`);
      ids.add(String(id));
    }
    return items;
  }

  public use(items: readonly Cmp[]): void {
    this.#items = items.toSorted((a, b) => idLength(b) - idLength(a));
    this.#loaded = true;
  }

  public get(id: string): CmpMatch | undefined {
    for (const item of this.#items) {
      const params = matchId(item, id);
      if (params) return { item, params };
    }
    return undefined;
  }
}

function assertFile(value: unknown, file: string): asserts value is Cmp {
  try {
    assertCmp(value);
  } catch (cause) {
    throw new TypeError(
      `Component file "${file}" must have a default component export.`,
      { cause },
    );
  }
}

function idLength({ id }: Cmp): number {
  return typeof id === "string" ? id.length : 0;
}
