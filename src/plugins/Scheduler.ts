import { log } from "../core/Log.ts";
import type { Kyro } from "../Kyro.ts";
import { plugin, type Plugin } from "./Plugin.ts";

const maxInterval = 2_147_483_647;

export interface ScheduledTask {
  name: string;
  every: number;
  immediate?: boolean;
  run(kyro: Kyro, signal: AbortSignal): void | Promise<void>;
}

export function scheduler(...tasks: ScheduledTask[]): Plugin {
  const timers: ReturnType<typeof setInterval>[] = [];
  const active = new Map<string, Promise<void>>();
  let controller = new AbortController();

  const execute = (task: ScheduledTask, kyro: Kyro): void => {
    if (active.has(task.name)) return;
    const work = (async () => task.run(kyro, controller.signal))()
      .catch((error) =>
        log.error(`Scheduled task "${task.name}" failed.`, error),
      )
      .finally(() => active.delete(task.name));
    active.set(task.name, work);
  };

  return plugin({
    name: "scheduler",
    setup(kyro) {
      checkTasks(tasks);
      controller = new AbortController();
      for (const task of tasks) {
        timers.push(setInterval(execute, task.every, task, kyro));
        if (task.immediate) execute(task, kyro);
      }
    },
    async stop() {
      controller.abort();
      for (const timer of timers.splice(0)) clearInterval(timer);
      await Promise.all(active.values());
    },
  });
}

function checkTasks(tasks: readonly ScheduledTask[]): void {
  const names = new Set<string>();
  for (const { name, every } of tasks) {
    if (!name.trim() || !(every > 0) || every > maxInterval)
      throw new TypeError(
        "Scheduled tasks need a name and an interval between 1ms and 24 days.",
      );
    if (names.has(name))
      throw new Error(`Scheduled task "${name}" is duplicated.`);
    names.add(name);
  }
}
