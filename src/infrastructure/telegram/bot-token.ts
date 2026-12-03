/** Bot token shape: `<numeric bot id>:<35+ url-safe chars>`. Never logged. */
export const BOT_TOKEN_PATTERN = /^\d+:[A-Za-z0-9_-]{30,}$/;

export function isBotTokenFormat(value: string): boolean {
  return BOT_TOKEN_PATTERN.test(value);
}

/** The Telegram bot id encoded before the colon. Call only on a validated token. */
export function botIdFromToken(token: string): number {
  return Number(token.slice(0, token.indexOf(":")));
}
