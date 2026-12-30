import type { Localization } from "discordeno";

const localizedName = /^[\p{Ll}\p{Lm}\p{Lo}\p{N}_-]{1,32}$/u;

export const commandName = /^[a-z0-9_-]{1,32}$/;

export function isText(value: string, max = 100): boolean {
  return Boolean(value.trim()) && value.length <= max;
}

export function checkNames(
  values: Localization | undefined,
  label: string,
): void {
  if (texts(values).some((value) => !localizedName.test(value)))
    throw new TypeError(`${label} localized names are invalid.`);
}

export function checkTexts(
  values: Localization | undefined,
  label: string,
  field: "names" | "descriptions",
): void {
  if (texts(values).some((value) => !isText(value)))
    throw new TypeError(
      `${label} localized ${field} must contain 1-100 characters.`,
    );
}

function texts(values: Localization | undefined): string[] {
  return Object.values(values ?? {}).filter((value) => value !== null);
}
