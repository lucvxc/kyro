interface Word {
  value: string;
  start: number;
}

export class Words {
  public readonly values: readonly string[];
  readonly #words: readonly Word[];

  public constructor(
    public readonly text: string,
    words: readonly Word[] = split(text),
  ) {
    this.#words = words;
    this.values = words.map((word) => word.value);
  }

  public get length(): number {
    return this.#words.length;
  }

  public at(index: number): string | undefined {
    return this.values[index];
  }

  public join(start: number, end: number): string {
    return this.values.slice(start, end).join(" ");
  }

  public rest(index: number): string | undefined {
    const word = this.#words[index];
    if (!word || index === this.#words.length - 1) return word?.value;
    return this.text.slice(word.start).trimEnd();
  }

  public skip(count: number): Words {
    return new Words(this.text, this.#words.slice(count));
  }
}

function split(text: string): Word[] {
  const words: Word[] = [];
  let index = 0;

  while (index < text.length) {
    if (/\s/.test(text[index]!)) {
      index += 1;
      continue;
    }
    const start = index;
    const quoted = readQuoted(text, index);
    if (quoted) {
      words.push({ value: quoted.value, start });
      index = quoted.end;
      continue;
    }
    while (index < text.length && !/\s/.test(text[index]!)) index += 1;
    words.push({ value: text.slice(start, index), start });
  }

  return words;
}

function readQuoted(
  text: string,
  start: number,
): { value: string; end: number } | undefined {
  const quote = text[start]!;
  if (quote !== '"' && quote !== "'") return undefined;

  let value = "";
  for (let index = start + 1; index < text.length; index += 1) {
    const character = text[index]!;
    const next = text[index + 1];
    if (character === "\\" && (next === quote || next === "\\")) {
      value += next;
      index += 1;
    } else if (character === quote) {
      const closed = next === undefined || /\s/.test(next);
      return closed ? { value, end: index + 1 } : undefined;
    } else value += character;
  }
  return undefined;
}
