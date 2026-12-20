/** Small closed shapes for data-only recipes and reduced observations.
 * JSON must already have passed parseStrictJson. Read known own fields only.
 * Never place user text or a URL in a diagnostic. */
type Decoder<T> = (input: unknown) => T;
export function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid journey evidence or plan.");
}

export function oneOf<const T extends readonly string[]>(...values: T): Decoder<T[number]> {
  return input => {
    check(typeof input === "string" && values.includes(input));
    return input;
  };
}

export function text(pattern: RegExp): Decoder<string> {
  return input => {
    check(typeof input === "string" && pattern.test(input));
    return input;
  };
}

export function number(min: number, max: number): Decoder<number> {
  return input => {
    check(typeof input === "number" && Number.isSafeInteger(input) && input >= min && input <= max);
    return input;
  };
}
export const bool: Decoder<boolean> = input => {
  check(typeof input === "boolean");
  return input;
};
export function optional<T>(item: Decoder<T>): Decoder<T | null> {
  return input => input === null ? null : item(input);
}
export function list<T>(item: Decoder<T>, max: number, min = 0): Decoder<T[]> {
  return input => {
    check(Array.isArray(input) && input.length >= min && input.length <= max);
    return input.map(v => item(v));
  };
}
export function object<T extends Record<string, Decoder<unknown>>>(fields: T) {
  return (input: unknown): { [K in keyof T]: ReturnType<T[K]> } => {
    check(input && typeof input === "object" && !Array.isArray(input));
    const keys = Object.keys(fields);
    check(Object.keys(input).length === keys.length);
    const entries = keys.map(k => {
      check(Object.hasOwn(input, k));
      return [k, fields[k]((input as Record<string, unknown>)[k])];
    });
    return Object.fromEntries(entries);
  };
}
export function distinct<T>(items: T[]) {
  check(new Set(items).size === items.length);
  return items;
}
