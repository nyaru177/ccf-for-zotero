export function normalizeSelectorText(value: string): string {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}+]+/gu, " ")
    .trim();
}

export function prepareSelectorQuery(value: string) {
  const text = normalizeSelectorText(value);
  const tokens = text ? text.split(" ") : [];
  return {
    text,
    compact: tokens.join(""),
    wordPrefixes: tokens.map((token) => ` ${token}`),
    shortWord: /^[a-z0-9]{1,3}$/.test(text),
  };
}

export type SelectorQuery = ReturnType<typeof prepareSelectorQuery>;

export function scoreSelectorField(field: string, query: SelectorQuery): number {
  if (field === query.text) return 900;
  if (field.startsWith(query.text)) return 700;
  if (query.shortWord) {
    return field.includes(query.wordPrefixes[0]) ? 520 : 0;
  }
  if (field.includes(query.text)) return 520;
  if (query.wordPrefixes.length < 2) return 0;

  // Each token must start a distinct word in the same field, in query order.
  const words = ` ${field}`;
  let offset = 0;
  for (const prefix of query.wordPrefixes) {
    const index = words.indexOf(prefix, offset);
    if (index < 0) return 0;
    offset = index + prefix.length;
  }
  return 420;
}
