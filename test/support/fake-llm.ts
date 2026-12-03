import Fastify from "fastify";
import sharp from "sharp";

export interface FakeLlmReply {
  readonly status?: number;
  readonly content?: string;
  readonly usage?: {
    readonly promptTokens?: number;
    readonly completionTokens?: number;
  };
}

export interface FakeLlmRequest {
  readonly body: Readonly<Record<string, unknown>>;
  readonly authorization: string | undefined;
  readonly at: number;
}

export interface FakeLlmUnexpected {
  readonly method: string;
  readonly url: string;
  readonly reason: string;
}

export interface FakeLlmServer {
  /** Value for `LLM_BASE_URL`. */
  readonly url: string;
  readonly requests: readonly FakeLlmRequest[];
  readonly unexpected: readonly FakeLlmUnexpected[];
  script(reply: FakeLlmReply): void;
  clear(): void;
  close(): Promise<void>;
}

/**
 * OpenAI-compatible Chat Completions fake. Replies are scripted one at a time;
 * an unscripted or unknown request is a test failure, never a silent success.
 */
export async function startFakeLlm(): Promise<FakeLlmServer> {
  const server = Fastify({ logger: false });
  const requests: FakeLlmRequest[] = [];
  const unexpected: FakeLlmUnexpected[] = [];
  const replies: FakeLlmReply[] = [];
  const png = await sharp({
    create: { width: 16, height: 16, channels: 3, background: "#3377ff" },
  })
    .png()
    .toBuffer();

  server.post("/chat/completions", async (request, res) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    requests.push({
      body,
      authorization:
        typeof request.headers.authorization === "string"
          ? request.headers.authorization
          : undefined,
      at: Date.now(),
    });
    const reply = replies.shift();
    if (!reply) {
      unexpected.push({ method: "POST", url: request.url, reason: "unscripted completion" });
      return res.status(500).send({ error: { message: "unscripted completion" } });
    }
    const status = reply.status ?? 200;
    if (status >= 400) {
      return res.status(status).send({
        error: { message: `scripted ${status}`, type: "scripted_error" },
      });
    }
    const model = typeof body.model === "string" ? body.model : "fake-model";
    return res.send({
      id: `chatcmpl-fake-${requests.length}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: { role: "assistant", content: reply.content ?? "" },
        },
      ],
      usage: {
        prompt_tokens: reply.usage?.promptTokens ?? 11,
        completion_tokens: reply.usage?.completionTokens ?? 7,
        total_tokens: (reply.usage?.promptTokens ?? 11) + (reply.usage?.completionTokens ?? 7),
      },
    });
  });

  server.get<{ Params: { name: string } }>("/img/:name", async (request, res) => {
    if (!/^\d+\.png$/.test(request.params.name)) {
      unexpected.push({ method: "GET", url: request.url, reason: "unknown image" });
      return res.status(500).send({ error: "unknown image" });
    }
    return res.header("content-type", "image/png").send(png);
  });

  server.setNotFoundHandler(async (request, res) => {
    unexpected.push({ method: request.method, url: request.url, reason: "unknown path" });
    return res.status(500).send({ error: "unknown path" });
  });

  await server.listen({ host: "127.0.0.1", port: 0 });
  const address = server.server.address();
  if (!address || typeof address === "string") throw new Error("fake LLM has no port");

  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    unexpected,
    script(reply) {
      replies.push(reply);
    },
    clear() {
      requests.length = 0;
      unexpected.length = 0;
    },
    async close() {
      await server.close();
    },
  };
}
