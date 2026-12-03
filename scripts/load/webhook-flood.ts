import { Agent, request } from "node:http";

import type { LoadBot } from "./seed.js";
import { summarize, type LatencySummary } from "./stats.js";

export interface FloodResult {
  readonly sent: number;
  readonly non200: number;
  readonly networkErrors: number;
  readonly networkErrorCodes: Record<string, number>;
  readonly latency: LatencySummary;
  readonly latencyPhases: {
    readonly first10Percent: LatencySummary;
    readonly remaining: LatencySummary;
  };
  readonly timings: Record<string, LatencySummary>;
}

export interface FloodOptions {
  readonly bots: readonly LoadBot[];
  readonly rate: number;
  readonly durationS: number;
  readonly baseUrl: string;
  readonly onProgress?: (sent: number, p95: number | null) => void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function updateBody(bot: LoadBot, sequence: number): string {
  const start = sequence % 10 < 2;
  const text = start ? "/start" : `load ${sequence}`;
  return JSON.stringify({
    update_id: sequence + 1,
    message: {
      message_id: sequence + 1,
      date: Math.floor(Date.now() / 1000),
      chat: { id: bot.ownerId, type: "private", first_name: "Load owner" },
      from: { id: bot.ownerId, is_bot: false, first_name: "Load owner" },
      text,
      ...(start ? { entities: [{ type: "bot_command", offset: 0, length: 6 }] } : {}),
    },
  });
}

function postWebhook(
  url: string,
  body: string,
  secret: string,
  agent: Agent,
): Promise<{ status: number; timing: string | undefined }> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "POST",
        agent,
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
          "X-Telegram-Bot-Api-Secret-Token": secret,
        },
      },
      (response) => {
        response.resume();
        response.once("end", () => {
          const timing = response.headers["server-timing"];
          resolve({
            status: response.statusCode ?? 0,
            timing: typeof timing === "string" ? timing : undefined,
          });
        });
      },
    );
    req.once("error", reject);
    req.end(body);
  });
}

/**
 * Open-loop webhook flood: sends keep their schedule even when the server is
 * slow, so latency pressure is measured instead of hidden by the client.
 */
export async function flood(options: FloodOptions): Promise<FloodResult> {
  if (options.bots.length === 0) throw new Error("webhook flood needs at least one bot");
  if (!Number.isFinite(options.rate) || options.rate <= 0) throw new Error("rate must be positive");
  if (!Number.isFinite(options.durationS) || options.durationS <= 0) {
    throw new Error("duration must be positive");
  }

  const total = Math.max(1, Math.floor(options.rate * options.durationS));
  const intervalMs = 1000 / options.rate;
  const latencies: number[] = [];
  const latencyIndexes: number[] = [];
  const timingSamples = new Map<string, number[]>();
  const tasks: Promise<void>[] = [];
  const perBotSequence = new Array<number>(options.bots.length).fill(0);
  let sent = 0;
  let non200 = 0;
  let networkErrors = 0;
  const networkErrorCodes = new Map<string, number>();
  let latencyCount = 0;
  let nextBot = 0;

  const progressTimer = setInterval(() => {
    if (!options.onProgress) return;
    if (latencyCount === 0) {
      options.onProgress(sent, null);
      return;
    }
    options.onProgress(sent, summarize(Float64Array.from(latencies)).p95);
  }, 10_000);
  const agent = new Agent({
    keepAlive: true,
    maxSockets: Math.max(100, Math.ceil(options.rate * 10)),
    // Warm-up opens far more sockets than steady-state traffic needs. Keep only
    // a small hot pool so the client never reuses a socket at the exact moment
    // the server closes it after its five-second idle timeout.
    maxFreeSockets: 8,
  });

  try {
    for (let start = 0; start < options.bots.length; start += 100) {
      await Promise.all(
        options.bots.slice(start, start + 100).map(async (bot) => {
          const warm = await postWebhook(
            `${options.baseUrl}/webhook/${bot.botId}/${bot.secret}`,
            "{}",
            bot.secret,
            agent,
          );
          if (warm.status !== 400) throw new Error("webhook warm-up was rejected");
        }),
      );
    }

    let nextAt = performance.now();
    for (let index = 0; index < total; index += 1) {
      const waitMs = nextAt - performance.now();
      if (waitMs > 0) await sleep(waitMs);
      nextAt += intervalMs;

      const botIndex = nextBot;
      nextBot = (nextBot + 1) % options.bots.length;
      const bot = options.bots[botIndex];
      if (!bot) throw new Error("webhook flood lost bot ordering");
      const sequence = perBotSequence[botIndex] ?? 0;
      perBotSequence[botIndex] = sequence + 1;
      const url = `${options.baseUrl}/webhook/${bot.botId}/${bot.secret}`;
      const body = updateBody(bot, sequence);

      tasks.push(
        (async () => {
          const started = performance.now();
          try {
            const response = await postWebhook(url, body, bot.secret, agent);
            latencies.push(performance.now() - started);
            latencyIndexes.push(index);
            latencyCount += 1;
            if (response.status !== 200) non200 += 1;
            for (const match of response.timing?.matchAll(/([a-z]+);dur=([0-9.]+)/g) ?? []) {
              const values = timingSamples.get(match[1] ?? "") ?? [];
              values.push(Number(match[2]));
              timingSamples.set(match[1] ?? "", values);
            }
          } catch (error) {
            networkErrors += 1;
            const code =
              error instanceof Error && "code" in error && typeof error.code === "string"
                ? error.code
                : "unknown";
            networkErrorCodes.set(code, (networkErrorCodes.get(code) ?? 0) + 1);
          } finally {
            sent += 1;
          }
        })(),
      );
    }
    await Promise.all(tasks);
  } finally {
    clearInterval(progressTimer);
    agent.destroy();
  }

  const cutoff = Math.max(1, Math.ceil(total * 0.1));
  const first = latencies.filter((_, position) => (latencyIndexes[position] ?? total) < cutoff);
  const remaining = latencies.filter(
    (_, position) => (latencyIndexes[position] ?? total) >= cutoff,
  );
  return {
    sent,
    non200,
    networkErrors,
    networkErrorCodes: Object.fromEntries(networkErrorCodes),
    latency: summarize(Float64Array.from(latencies)),
    latencyPhases: {
      first10Percent: summarize(Float64Array.from(first)),
      remaining: summarize(Float64Array.from(remaining)),
    },
    timings: Object.fromEntries(
      [...timingSamples].map(([name, values]) => [name, summarize(Float64Array.from(values))]),
    ),
  };
}
