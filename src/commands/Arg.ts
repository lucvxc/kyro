import type { Localization } from "discordeno";
import { checkNames, checkTexts, commandName, isText } from "./Locale.ts";

export type ArgType =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "user"
  | "role"
  | "channel"
  | "attachment";

export interface ArgChoice {
  name: string;
  value: string | number;
  nameLocalizations?: Localization;
}

export interface Arg {
  type: ArgType;
  description?: string;
  nameLocalizations?: Localization;
  descriptionLocalizations?: Localization;
  required?: boolean;
  default?: string | number | boolean;
  choices?: readonly ArgChoice[];
  autocomplete?: boolean;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  channelTypes?: readonly number[];
}

export type Args = Record<string, Arg>;

export function checkArgs(args: Args | undefined): void {
  const entries = Object.entries(args ?? {});
  if (entries.length > 25)
    throw new TypeError("Commands can have at most 25 arguments.");

  let optional = false;
  for (const [name, arg] of entries) {
    checkText(name, arg);
    checkChoices(name, arg);
    checkDefault(name, arg);
    checkLimits(name, arg);

    if (arg.required && optional)
      throw new TypeError(
        "Required arguments must be declared before optional arguments.",
      );
    optional ||= !arg.required;
  }
}

function checkText(name: string, arg: Arg): void {
  ensure(
    commandName.test(name),
    name,
    "must use 1-32 lowercase letters, numbers, hyphens, or underscores.",
  );
  ensure(
    arg.description === undefined || isText(arg.description),
    name,
    "description must contain 1-100 characters.",
  );
  checkNames(arg.nameLocalizations, `Argument "${name}"`);
  checkTexts(
    arg.descriptionLocalizations,
    `Argument "${name}"`,
    "descriptions",
  );
}

function checkChoices(name: string, arg: Arg): void {
  const hasValue = arg.type === "string" || isNumeric(arg);
  ensure(
    !arg.autocomplete || !arg.choices?.length,
    name,
    "cannot use both autocomplete and choices.",
  );
  ensure(
    !arg.autocomplete || hasValue,
    name,
    "autocomplete is only supported for strings and numbers.",
  );
  if (!arg.choices) return;

  ensure(hasValue, name, "choices are only supported for strings and numbers.");
  ensure(
    arg.choices.length > 0 && arg.choices.length <= 25,
    name,
    "must have between 1 and 25 choices.",
  );
  for (const choice of arg.choices) {
    ensure(
      isText(choice.name),
      name,
      "choice names must contain 1-100 characters.",
    );
    ensure(
      typeof choice.value !== "string" ||
        (choice.value.length > 0 && choice.value.length <= 100),
      name,
      "string choice values must contain 1-100 characters.",
    );
    checkTexts(
      choice.nameLocalizations,
      `Argument "${name}" choice "${choice.name}"`,
      "names",
    );
  }
}

function checkDefault(name: string, arg: Arg): void {
  if (arg.default === undefined) return;
  const type = isNumeric(arg) ? "number" : arg.type;
  ensure(
    typeof arg.default === type,
    name,
    "has a default value with the wrong type.",
  );
  ensure(!arg.required, name, "cannot be required and have a default value.");
  ensure(
    arg.type !== "integer" || Number.isInteger(arg.default),
    name,
    "integer default must be an integer.",
  );
}

function checkLimits(name: string, arg: Arg): void {
  ensure(
    (arg.minLength ?? arg.maxLength) === undefined || arg.type === "string",
    name,
    "length constraints require a string.",
  );
  ensure(
    (arg.min ?? arg.max) === undefined || isNumeric(arg),
    name,
    "min and max require a number.",
  );
  ensure(
    !arg.channelTypes || arg.type === "channel",
    name,
    "channel types require a channel.",
  );
  ensure(
    (arg.min ?? -Infinity) <= (arg.max ?? Infinity),
    name,
    "minimum cannot exceed its maximum.",
  );
  ensure(
    (arg.minLength ?? 0) <= (arg.maxLength ?? Infinity),
    name,
    "minimum length cannot exceed its maximum length.",
  );
}

function isNumeric(arg: Arg): boolean {
  return arg.type === "number" || arg.type === "integer";
}

function ensure(valid: boolean, name: string, message: string): void {
  if (!valid) throw new TypeError(`Argument "${name}" ${message}`);
}
