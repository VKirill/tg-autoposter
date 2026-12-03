import type { DomainError } from "../../../shared/index.js";

export interface ConversationErrorSnapshot {
  readonly code: string;
  readonly messageKey: string;
  readonly params: DomainError["params"];
}

export function errorSnapshot(error: DomainError): ConversationErrorSnapshot {
  return { code: error.code, messageKey: error.messageKey, params: { ...error.params } };
}
