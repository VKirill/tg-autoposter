import http from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { createLogger } from "../logger/index.js";
import {
  CalendarError,
  createGoogleCalendarClient,
  type CalendarEventInput,
} from "./calendar-client.js";

const logger = createLogger({ level: "silent", version: "test" });
const CALENDAR_ID = "team@group.calendar.google.com";
const EVENT: CalendarEventInput = {
  summary: "POST",
  start: { dateTime: "2026-01-10T12:30:00", timeZone: "Europe/Moscow" },
  end: { dateTime: "2026-01-10T12:45:00", timeZone: "Europe/Moscow" },
  transparency: "opaque",
  extendedProperties: { private: { tgap: "1" } },
};

interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly url: URL;
  readonly authorization: string | undefined;
  readonly body: unknown;
}

type FakeHandler = (
  request: RecordedRequest,
) => { readonly status?: number; readonly body?: unknown } | undefined;

async function startFakeCalendar(handler: FakeHandler) {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      const url = new URL(request.url ?? "/", "http://calendar.test");
      const recorded: RecordedRequest = {
        method: request.method ?? "",
        path: url.pathname,
        url,
        authorization: request.headers.authorization,
        body: rawBody === "" ? undefined : JSON.parse(rawBody),
      };
      requests.push(recorded);
      const result = handler(recorded) ?? { status: 500, body: { error: "unexpected request" } };
      response.writeHead(result.status ?? 200, { "content-type": "application/json" });
      response.end(JSON.stringify(result.body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const client = createGoogleCalendarClient({
    clientEmail: "calendar@example.iam.gserviceaccount.com",
    privateKey: "-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----\n",
    logger,
    rootUrl: `http://127.0.0.1:${port}/`,
  });
  return {
    client,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const servers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((close) => close()));
});

async function fakeCalendar(handler: FakeHandler) {
  const fake = await startFakeCalendar(handler);
  servers.push(fake.close);
  return fake;
}

describe("createGoogleCalendarClient", () => {
  it("reads calendar summary and timezone through the injected rootUrl", async () => {
    const fake = await fakeCalendar(() => ({
      body: { summary: "Публикации", timeZone: "Europe/Moscow" },
    }));

    await expect(fake.client.getCalendar(CALENDAR_ID)).resolves.toEqual({
      summary: "Публикации",
      timeZone: "Europe/Moscow",
    });
    expect(fake.requests[0]).toMatchObject({
      method: "GET",
      path: `/calendar/v3/calendars/${encodeURIComponent(CALENDAR_ID)}`,
      authorization: "Bearer calendar-client-test-token",
    });
  });

  it("upserts with PUT and sends only the event fields plus confirmed status", async () => {
    const fake = await fakeCalendar(() => ({ body: {} }));

    await fake.client.upsertEvent(CALENDAR_ID, "tgapabc", EVENT);
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]).toMatchObject({
      method: "PUT",
      path: `/calendar/v3/calendars/${encodeURIComponent(CALENDAR_ID)}/events/tgapabc`,
    });
    expect(fake.requests[0]?.body).toEqual({ ...EVENT, status: "confirmed" });
  });

  it("falls back to insert with the stable id when update answers 404", async () => {
    const fake = await fakeCalendar((request) =>
      request.method === "PUT" ? { status: 404, body: { error: "missing" } } : { body: {} },
    );

    await fake.client.upsertEvent(CALENDAR_ID, "tgapabc", EVENT);
    expect(fake.requests.map((request) => request.method)).toEqual(["PUT", "POST"]);
    expect(fake.requests[1]?.path).toBe(
      `/calendar/v3/calendars/${encodeURIComponent(CALENDAR_ID)}/events`,
    );
    expect(fake.requests[1]?.body).toEqual({ id: "tgapabc", ...EVENT });
  });

  it("treats delete 404 and 410 as success", async () => {
    const fake = await fakeCalendar(() => ({ status: 410, body: {} }));
    await expect(fake.client.deleteEvent(CALENDAR_ID, "tgapabc")).resolves.toBeUndefined();
  });

  it("follows nextPageToken and sends the private extended-property filter", async () => {
    const fake = await fakeCalendar((request) => {
      if (!request.url.searchParams.has("pageToken")) {
        return {
          body: {
            nextPageToken: "two",
            items: [
              { id: "one", start: { dateTime: "2026-01-10T12:30:00+03:00" } },
              { id: "broken" },
            ],
          },
        };
      }
      return {
        body: {
          items: [{ id: "two", start: { dateTime: "2026-01-11T12:30:00+03:00" } }],
        },
      };
    });

    const events = await fake.client.listOwnEvents(CALENDAR_ID, {
      timeMin: new Date("2026-01-01T00:00:00.000Z"),
      timeMax: new Date("2026-02-01T00:00:00.000Z"),
    });
    expect(events.map((event) => event.eventId)).toEqual(["one", "two"]);
    expect(events[0]?.start.toISOString()).toBe("2026-01-10T09:30:00.000Z");
    expect(fake.requests).toHaveLength(2);
    for (const request of fake.requests) {
      expect(request.url.searchParams.getAll("privateExtendedProperty")).toEqual(["tgap=1"]);
      expect(request.url.searchParams.get("showDeleted")).toBe("false");
      expect(request.url.searchParams.get("singleEvents")).toBe("true");
      expect(request.url.searchParams.get("maxResults")).toBe("250");
    }
    expect(fake.requests[1]?.url.searchParams.get("pageToken")).toBe("two");
  });

  it.each([
    [{ status: 403, body: { error: { errors: [{ reason: "forbidden" }] } } }, "gcal_forbidden"],
    [
      { status: 403, body: { error: { errors: [{ reason: "rateLimitExceeded" }] } } },
      "gcal_rate_limited",
    ],
    [{ status: 429, body: {} }, "gcal_rate_limited"],
    [{ status: 500, body: {} }, "gcal_unavailable"],
  ] as const)("maps Google failure %# to %s", async (failure, code) => {
    const fake = await fakeCalendar(() => failure);
    const promise = fake.client.getCalendar(CALENDAR_ID);
    await expect(promise).rejects.toBeInstanceOf(CalendarError);
    await expect(promise).rejects.toMatchObject({ code });
  });

  it("maps 404 outside upsert/delete to gcal_not_found", async () => {
    const fake = await fakeCalendar(() => ({ status: 404, body: {} }));
    await expect(fake.client.getCalendar(CALENDAR_ID)).rejects.toMatchObject({
      code: "gcal_not_found",
    });
  });
});
