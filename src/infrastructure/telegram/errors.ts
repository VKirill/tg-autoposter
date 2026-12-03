/** The bot is unknown, disabled, revoked or belongs to a disabled tenant. */
export class BotUnavailableError extends Error {
  readonly botId: string;
  override readonly name = "BotUnavailableError";

  constructor(botId: string) {
    super(`bot unavailable: ${botId}`);
    this.botId = botId;
  }
}
