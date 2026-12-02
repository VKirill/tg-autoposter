export type DomainErrorParams = Readonly<Record<string, string | number | boolean>>;

/**
 * Base class for expected business errors. `code` is stable for logs and APIs,
 * `messageKey` and `params` are used by handlers to build a localized message.
 * Params must never contain secrets or post content.
 */
export class DomainError extends Error {
  readonly code: string;
  readonly messageKey: string;
  readonly params: DomainErrorParams;

  constructor(
    code: string,
    messageKey: string,
    params: DomainErrorParams = {},
    options?: ErrorOptions,
  ) {
    super(`${code} (${messageKey})`, options);
    this.name = new.target.name;
    this.code = code;
    this.messageKey = messageKey;
    this.params = Object.freeze({ ...params });
  }
}
