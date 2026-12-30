import { styleText } from "node:util";
import type { LogContext, Logger } from "./Logger.ts";

type Color = Parameters<typeof styleText>[0];

const maxHistory = 50;
const history: { message: string; time: number }[] = [];
let errors = 0;

const fallback: Logger = {
  debug: (message, context) =>
    console.debug(...line("gray", message, undefined, context)),
  info: (message, context) =>
    console.log(...line("white", message, undefined, context)),
  warn: (message, context) =>
    console.warn(...line("yellow", message, undefined, context)),
  error: (message, cause, context) =>
    console.error(...line("red", message, cause, context)),
};

let active: Logger = fallback;

export function setLogger(logger?: Logger): void {
  active = logger ?? fallback;
}

export const log = {
  debug(message: string, context?: LogContext): void {
    active.debug(message, context);
  },
  info(message: string, context?: LogContext): void {
    active.info(message, context);
  },
  warn(message: string, context?: LogContext): void {
    active.warn(message, context);
  },
  error(message: string, cause?: unknown, context?: LogContext): void {
    log.count(message);
    active.error(message, cause, context);
  },
  count(message: string): void {
    errors += 1;
    history.push({ message, time: Date.now() });
    if (history.length > maxHistory) history.shift();
  },
  get errors(): number {
    return errors;
  },
  get history(): readonly { message: string; time: number }[] {
    return history;
  },
};

function line(
  color: Color,
  message: string,
  cause?: unknown,
  context?: LogContext,
): unknown[] {
  const tag = `[${styleText("magentaBright", "KYRO")}]`;
  return [`${tag} ${styleText(color, message)}`, cause, context].filter(
    (value) => value !== undefined,
  );
}
