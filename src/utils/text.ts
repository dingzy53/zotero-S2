const punctuation = new Map(
  Object.entries({
    amp: "&",
    quot: '"',
    apos: "'",
    lt: "<",
    gt: ">",
    nbsp: " ",
    ndash: "–",
    mdash: "—",
    rsquo: "’",
    lsquo: "‘",
    ldquo: "“",
    rdquo: "”",
    hellip: "…",
    times: "×",
    minus: "−",
    plusmn: "±",
    copy: "©",
  }),
);

/** Decode one layer only. The plugin sandbox has no document or DOMParser. */
export function decodeEntities(text: string): string;
export function decodeEntities(text: string | undefined): string | undefined;
export function decodeEntities(
  text: string | null | undefined,
): string | null | undefined;
export function decodeEntities(text: string | null | undefined) {
  if (!text?.includes("&")) return text;
  return text.replace(
    /&(#[xX][\da-fA-F]+|#\d+|[a-zA-Z]+);/g,
    (raw, key: string) => {
      if (key[0] !== "#") return punctuation.get(key.toLowerCase()) ?? raw;
      const code = Number(
        key[1].toLowerCase() === "x" ? "0" + key.slice(1) : key.slice(1),
      );
      if (
        !Number.isInteger(code) ||
        code === 0 ||
        code > 0x10ffff ||
        (code >= 0xd800 && code <= 0xdfff)
      )
        return raw;
      return String.fromCodePoint(code);
    },
  );
}
