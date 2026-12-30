const units = ["", "k", "m", "b", "t"];

export function compact(value: number): string {
  let size = Math.abs(value);
  let unit = 0;
  while (size >= (unit ? 999.95 : 1_000) && unit < units.length - 1) {
    size /= 1_000;
    unit += 1;
  }
  const text = unit ? size.toFixed(1).replace(/\.0$/, "") : String(size);
  return `${value < 0 ? "-" : ""}${text}${units[unit]}`;
}

export function fill(
  input: string,
  values: Readonly<Record<string, string | number>>,
): string {
  const entries = new Map(
    Object.entries(values)
      .filter(([key]) => key)
      .map(([key, value]) => [key.toLowerCase(), String(value)]),
  );
  if (!entries.size) return input;
  const keys = [...entries.keys()].sort((a, b) => b.length - a.length);
  return input.replace(
    new RegExp(keys.map(escape).join("|"), "gi"),
    (key) => entries.get(key.toLowerCase()) ?? key,
  );
}

export function codes<T>(
  values: Iterable<T>,
  format: (value: T) => string = (value) => String(value),
): string {
  return [...values]
    .map((value) => `\`${format(value).replaceAll("`", "\\`")}\``)
    .join(" · ");
}

export function groups<T, K>(
  values: Iterable<T>,
  by: (value: T) => K,
  format: (key: K, values: T[]) => string,
): string {
  return [...Map.groupBy(values, by)]
    .map(([key, items]) => format(key, items))
    .join("\n\n");
}

export const mention = Object.freeze({
  user: (id: string) => `<@${id}>`,
  role: (id: string) => `<@&${id}>`,
  channel: (id: string) => `<#${id}>`,
});

function escape(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
