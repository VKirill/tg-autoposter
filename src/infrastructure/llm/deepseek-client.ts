import OpenAI, { APIConnectionError, APIConnectionTimeoutError, APIError } from "openai";
import type { ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions/completions";

import type { Logger } from "../logger/index.js";
import { LlmError, type LlmClient, type LlmErrorCode, type LlmRequest } from "./llm-client.js";

export interface DeepSeekClientOptions {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly logger: Logger;
  readonly timeoutMs?: number;
}

function errorSummary(error: unknown): { status: number | undefined; name: string } {
  return {
    status: error instanceof APIError ? error.status : undefined,
    name: error instanceof Error ? error.name : typeof error,
  };
}

function codeOf(error: unknown): LlmErrorCode {
  if (error instanceof APIConnectionTimeoutError) return "llm_timeout";
  if (error instanceof APIError) {
    if (error.status === 429) return "llm_rate_limited";
    if (error.status === 401 || error.status === 403) return "llm_auth_failed";
    if (error.status === 400 || error.status === 404 || error.status === 422) {
      return "llm_bad_request";
    }
    if (error.status !== undefined && error.status >= 500) return "llm_unavailable";
  }
  if (error instanceof APIConnectionError) return "llm_unavailable";
  return "llm_unavailable";
}

function asLlmError(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  return new LlmError(codeOf(error), undefined, { cause: errorSummary(error) });
}

function validOutput(text: string, json: boolean): boolean {
  if (text.trim() === "") return false;
  if (!json) return true;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * DeepSeek through its OpenAI-compatible Chat Completions API. The SDK retryer
 * is off: output validation owns the single blank/invalid-JSON retry, and all
 * mapped API errors fail without a retry.
 */
export function createDeepSeekClient(options: DeepSeekClientOptions): LlmClient {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const client = new OpenAI({
    apiKey: options.apiKey,
    baseURL: options.baseUrl,
    timeout: timeoutMs,
    maxRetries: 0,
  });
  const logger = options.logger.child({ component: "deepseek-client" });

  return {
    async complete(request: LlmRequest) {
      const body = {
        model: options.model,
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.user },
        ],
        max_tokens: request.maxTokens,
        temperature: request.temperature,
        response_format: request.json ? { type: "json_object" } : undefined,
        thinking: { type: "disabled" },
        user_id: request.userId,
      } as unknown as ChatCompletionCreateParamsNonStreaming;

      for (const attempt of [1, 2]) {
        logger.debug({ attempt, json: request.json, maxTokens: request.maxTokens }, "llm call");
        const started = Date.now();
        try {
          const completion = await client.chat.completions.create(body);
          const content = completion.choices[0]?.message?.content ?? "";
          if (!validOutput(content, request.json)) {
            if (attempt === 1) {
              logger.debug({ attempt, json: request.json }, "llm output invalid, retrying");
              continue;
            }
            throw new LlmError("llm_invalid_output");
          }
          return {
            text: content,
            promptTokens: completion.usage?.prompt_tokens ?? 0,
            completionTokens: completion.usage?.completion_tokens ?? 0,
            durationMs: Date.now() - started,
            model: completion.model || options.model,
          };
        } catch (error) {
          const llmError = asLlmError(error);
          if (llmError.code === "llm_rate_limited") logger.warn("llm rate limited");
          throw llmError;
        }
      }
      throw new LlmError("llm_invalid_output");
    },
  };
}
