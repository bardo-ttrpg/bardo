import { normalProtected, type Protected } from "./lens.ts";

const MAX_SCAN = 64 * 1024;
const MAX_LINES = 400;
const BARE_ID = /^[a-z][a-z0-9_.-]{0,79}$/;

const isBlank = (c: string) => c === " " || c === "\t";
const isKeyChar = (c: string) =>
  (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_";

/**
 * The text of a value as written: a quoted string's content, however broken, or the bare text. A
 * double-quoted value is read as JSON where it parses; a single-quoted one as YAML writes it, with
 * `''` for a quote.
 */
const looseText = (raw: string): string => {
  const text = raw.trim();
  if (text.startsWith("'")) {
    const inner = text.slice(1);
    return (inner.endsWith("'") ? inner.slice(0, -1) : inner).replaceAll(
      "''",
      "'",
    );
  }
  if (!text.startsWith('"')) return text;
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "string") return value;
  } catch {}
  const inner = text.slice(1);
  return inner.endsWith('"') ? inner.slice(0, -1) : inner;
};

const looseList = (raw: string): string[] => {
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value))
      return value.filter((v): v is string => typeof v === "string");
  } catch {}
  return [...raw.matchAll(/"([^"]*)"|'([^']*)'/g)].map(
    (m) => m[1] ?? m[2] ?? "",
  );
};

/** `key: value` or `key : value`, as one pass over the line; null when the line is not one. */
const keyed = (line: string): { key: string; value: string } | null => {
  let end = 0;
  while (end < line.length && isKeyChar(line.charAt(end))) end++;
  if (end === 0) return null;
  let colon = end;
  while (colon < line.length && isBlank(line.charAt(colon))) colon++;
  return line.charAt(colon) === ":"
    ? { key: line.slice(0, end), value: line.slice(colon + 1) }
    : null;
};

/**
 * What an entity file that does not parse still says to hide: its names and aliases while it has a
 * shown_as, and the values of its secret block. The header is read line by line and forgiving, so
 * an error in an unrelated field cannot make the file forget what it hides; a party view then
 * redacts the file's name, in its path too (review m5-format #3). It reads the header however a
 * person may have written it by hand: after blank lines, with blanks around a fence, CR-only line
 * ends, indented as a whole, `key :`, single-quoted (re-review m5-sec P3-1). Null when the file
 * hides nothing or is not an entity file.
 */
export function recoverProtected(text: string): Protected | null {
  const lines = text
    .slice(0, MAX_SCAN)
    .replace(/\r\n?/g, "\n")
    .split("\n", MAX_LINES);
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first < 0 || (lines[first] ?? "").trim() !== "---") return null;
  const names: string[] = [];
  const aliases: string[] = [];
  const secrets: string[] = [];
  let shownAs: string | undefined;
  let id = "unreadable";
  let inSecret = false;
  let base = -1;
  for (const line of lines.slice(first + 1)) {
    const rest = line.trimStart();
    if (rest.trimEnd() === "---") break;
    if (rest === "") continue;
    const indent = line.length - rest.length;
    if (base < 0) base = indent;
    if (indent > base) {
      const colon = rest.indexOf(":");
      if (inSecret && colon > 0) secrets.push(looseText(rest.slice(colon + 1)));
      continue;
    }
    inSecret = false;
    const field = keyed(rest);
    if (field === null) continue;
    switch (field.key) {
      case "secret":
        inSecret = field.value.trim() === "";
        break;
      case "name":
        names.push(looseText(field.value));
        break;
      case "shown_as":
        if (shownAs === undefined && looseText(field.value) !== "")
          shownAs = looseText(field.value);
        break;
      case "aliases":
        aliases.push(...looseList(field.value));
        break;
      case "id":
        if (BARE_ID.test(looseText(field.value))) id = looseText(field.value);
        break;
    }
  }
  return normalProtected({
    id,
    names: shownAs === undefined ? [] : [...names, ...aliases],
    ...(shownAs === undefined ? {} : { shownAs }),
    secrets,
  });
}
