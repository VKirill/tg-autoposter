/** Telegram limit for `callback_data`, in bytes. */
export const CALLBACK_DATA_MAX_BYTES = 64;

const SEPARATOR = "|";

export interface ParsedCallbackData {
  readonly prefix: string;
  readonly shortId: string;
  readonly arg: string;
}

/**
 * Builds `<prefix>|<shortId>|<arg>`. Throws when a part contains `|` or the
 * result exceeds 64 bytes, so a bad button fails in tests, not in Telegram.
 */
export function encodeCallbackData(prefix: string, shortId: string | number, arg = ""): string {
  const parts = [prefix, String(shortId), arg];
  if (parts.some((part) => part.includes(SEPARATOR))) {
    throw new Error("callback part contains |");
  }
  const data = parts.join(SEPARATOR);
  if (Buffer.byteLength(data, "utf8") > CALLBACK_DATA_MAX_BYTES) {
    throw new Error("callback data too long");
  }
  return data;
}

/** Parses data built by `encodeCallbackData`; anything else → `null`. */
export function parseCallbackData(data: string): ParsedCallbackData | null {
  const parts = data.split(SEPARATOR);
  if (parts.length !== 3) return null;
  const [prefix, shortId, arg] = parts as [string, string, string];
  if (prefix === "" || shortId === "") return null;
  return { prefix, shortId, arg };
}
