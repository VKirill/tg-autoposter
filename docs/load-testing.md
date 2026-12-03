---
title: Load testing
status: validated
updated: 2026-12-03
tags: [load, performance, launch]
---

[Back to README](../README.md) · [Development →](development.md)

# Load testing

## Purpose

`pnpm load:test` proves the public-launch capacity targets before real users arrive: many tenant bots receive webhook updates at once while a large batch of scheduled posts becomes due in the same minute. The harness runs the real webhook server and worker against isolated local infrastructure, so failures point at application bottlenecks rather than a developer's manual test data.

## Setup

```mermaid
flowchart LR
  run["load generator<br/>scripts/load/run.ts"]
  wh["webhook-server<br/>validate + dedupe + enqueue"]
  redis[("Redis db 15<br/>webhook + publish queues")]
  pg[("PostgreSQL<br/>tg_autoposter_load")]
  worker["worker<br/>grammY updates + publish jobs"]
  fake["fake Bot API process<br/>fast mode"]

  run -->|webhook flood| wh
  run -->|publish jobs| redis
  wh -->|webhook jobs| redis
  redis --> worker
  wh --> pg
  worker --> pg
  worker --> fake
```

The fake Bot API runs in fast mode in its own process: it does not retain request bodies, answers immediately, counts calls per method, and detects repeated `sendMessage` calls for the same bot, chat and text. Running it outside the load generator keeps Bot API traffic from delaying the latency measurements in the generator's event loop.

Before measurement the flood client warms the webhook secret cache with empty invalid-update requests. Those warm-up requests receive the expected 400 response and are not counted. The client then uses a small keep-alive pool: retaining every parallel warm-up socket would leave most of them idle long enough for the server to close them, which creates loopback-only `ECONNRESET` races unrelated to webhook throughput.

## How to run

Start the development services first:

```sh
docker compose -f docker/compose.dev.yml up -d
```

Run the full target scenario:

```sh
pnpm load:test
```

Run a short smoke scenario:

```sh
pnpm load:test -- --bots 20 --rate 20 --duration 5 --posts 100
```

The extra `--` is required because `load:test` expands to `pnpm build && tsx scripts/load/run.ts`.

| Flag           | Default | Meaning                                          |
| -------------- | ------- | ------------------------------------------------ |
| `--bots`       | `1000`  | Synthetic tenant bots and one channel per bot    |
| `--rate`       | `200`   | Webhook requests per second                      |
| `--duration`   | `120`   | Flood length in seconds                          |
| `--posts`      | `5000`  | Scheduled posts due at the same minute           |
| `--skip-flood` | off     | Skip webhook load and run only the publish burst |
| `--skip-burst` | off     | Skip the publish burst and run only webhook load |

The harness creates or reuses the isolated `tg_autoposter_load` database, flushes only Redis database 15, and writes `bots.json`, child-process logs and `result.json` under `tmp/load/`. It never uses the development database, never sends traffic to Telegram, and never prints bot tokens or webhook secrets.

## Targets

| Target                                      | Limit      |
| ------------------------------------------- | ---------- |
| Webhook latency p95                         | `< 200 ms` |
| Non-200 responses plus network errors       | `0`        |
| Posts published after the common due minute | `≤ 600 s`  |
| Duplicate `sendMessage` calls               | `0`        |
| Failed or unknown posts                     | `0`        |

## Results

| Date       | Machine     | Commit        | Bots | Rate/s | Duration/s | p50 ms | p95 ms | p99 ms | Errors | Burst s | Duplicates | Verdict |
| ---------- | ----------- | ------------- | ---- | ------ | ---------- | ------ | ------ | ------ | ------ | ------- | ---------- | ------- |
| 2026-12-03 | Mac mini M4 | 7865adf-dirty | 1000 | 200    | 120        | 0.9    | 2.2    | 3.4    | 0      | 15      | 0          | pass    |
| 2026-12-03 | Mac mini M4 | 2e3d829-dirty | 1000 | 200    | 120        | 0.8    | 1.7    | 3.8    | 0      | 15      | 0          | pass    |

## Findings

- The final rerun on the shared bot-runtime composition, including Redis update deduplication, kept webhook acceptance at p95 2.2 ms with zero errors. The dedupe Redis lookup itself had p95 0.6 ms and enqueue p95 0.7 ms; the 5000-post burst finished in 15 s with zero duplicates.
- One intermediate run exposed two loopback `ECONNRESET` client errors. The harness retained many idle warm-up sockets, so a new request could be assigned to a socket just as Node closed it after the server idle timeout. The small keep-alive pool described above removes that client-side race.
- The first smoke harness registered generated fake-bot tokens instead of the exact synthetic load tokens. Telegram API calls then failed and retried inside bot update handling, inflating webhook latency. Registering the exact load tokens and webhook state in the fake API removed that harness defect; no application bottleneck was attributed to it.
- Synchronous grammY handling in the HTTP process dominated webhook latency before the queue split (p95 seconds rather than milliseconds). The webhook route now verifies the secret and enqueues the update with a deterministic BullMQ job id; the worker runs the grammY pipeline. Webhook latency therefore measures durable acceptance, while the burst phase first waits for the webhook queue to drain.
- Running the fake Bot API inside the load generator distorted the measurement: worker-triggered Bot API requests shared the generator's event loop with webhook response handling. Moving the fake into its own process removed that harness bottleneck and exposed the real enqueue latency.
- The burst result counts both channel posts and editor notifications in `sends`. Duplicate detection is stricter: it increments only when the same bot sends the same text to the same chat more than once.

## Limits of the method

- The fake Bot API answers instantly and never applies Telegram's real network latency, rate limiting, `429` responses or transient failures.
- All processes run on one machine, so PostgreSQL, Redis, the webhook server, the worker and the load generator share CPU and memory.
- Synthetic posts use small text-only content. Media rendering, long-post formats and external services are outside this scenario.
- The result is a launch smoke gate, not a capacity model for a multi-machine production deployment.
