import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface Module {
  file: string;
  values: unknown[];
}

export async function scan(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT")
        throw new Error(`Directory "${directory}" does not exist.`);
      throw error;
    },
  );
  const files: string[] = [];

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await scan(path)));
    else if (entry.isFile() && isModule(entry.name)) files.push(path);
  }

  return files;
}

export async function readModules(
  directory: string,
  fresh = false,
): Promise<Module[]> {
  const files = await scan(directory);
  return Promise.all(
    files.map(async (file) => {
      const module = (await import(moduleUrl(file, fresh))) as {
        default?: unknown;
      };
      const values = Array.isArray(module.default)
        ? module.default
        : [module.default];
      return { file, values };
    }),
  );
}

export function moduleUrl(file: string, fresh = false): string {
  const url = pathToFileURL(file);
  if (fresh) url.searchParams.set("kyro", `${Date.now()}-${Math.random()}`);
  return url.href;
}

function isModule(name: string): boolean {
  return (
    /\.(?:[cm]?[jt]s)$/.test(name) &&
    !/\.(?:d|test|spec)\.(?:[cm]?[jt]s)$/.test(name)
  );
}
