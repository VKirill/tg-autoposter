/** Provider-neutral LLM port. Prompts and completions never enter logs. */
export interface LlmRequest {
  readonly system: string;
  readonly user: string;
  readonly maxTokens: number;
  readonly json: boolean;
  /** Stable tenant/user id sent to the provider for abuse control. */
  readonly userId: string;
  readonly temperature?: number;
}

export interface LlmResult {
  readonly text: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly durationMs: number;
  readonly model: string;
}

export interface LlmClient {
  complete(request: LlmRequest): Promise<LlmResult>;
}

export type LlmErrorCode =
  | "llm_rate_limited"
  | "llm_timeout"
  | "llm_invalid_output"
  | "llm_auth_failed"
  | "llm_bad_request"
  | "llm_unavailable";

export class LlmError extends Error {
  readonly code: LlmErrorCode;

  constructor(code: LlmErrorCode, message?: string, options?: ErrorOptions) {
    super(message ?? code, options);
    this.name = "LlmError";
    this.code = code;
  }
}
