import { calendar, type calendar_v3 } from "@googleapis/calendar";
import { JWT } from "google-auth-library";

import type { Logger } from "../logger/index.js";

export interface CalendarEventInput {
  readonly summary: string;
  readonly start: { readonly dateTime: string; readonly timeZone: string };
  readonly end: { readonly dateTime: string; readonly timeZone: string };
  readonly transparency: "opaque";
  readonly extendedProperties: { readonly private: { readonly tgap: "1" } };
}

export interface CalendarClient {
  getCalendar(calendarId: string): Promise<{ summary: string; timeZone: string }>;
  upsertEvent(calendarId: string, eventId: string, event: CalendarEventInput): Promise<void>;
  deleteEvent(calendarId: string, eventId: string): Promise<void>;
  listOwnEvents(
    calendarId: string,
    range: { timeMin: Date; timeMax: Date },
  ): Promise<readonly { eventId: string; start: Date }[]>;
}

export type CalendarErrorCode =
  "gcal_forbidden" | "gcal_not_found" | "gcal_rate_limited" | "gcal_unavailable";

export class CalendarError extends Error {
  readonly code: CalendarErrorCode;

  constructor(code: CalendarErrorCode) {
    super(code);
    this.name = "CalendarError";
    this.code = code;
  }
}

export interface CreateGoogleCalendarClientOptions {
  readonly clientEmail: string;
  readonly privateKey: string;
  readonly logger: Logger;
  /** Test-only API origin; production always uses Google's default origin. */
  readonly rootUrl?: string;
}

const SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.readonly",
] as const;
const TEST_ACCESS_TOKEN = "calendar-client-test-token";

function statusOf(error: unknown): number | null {
  if (error === null || typeof error !== "object") return null;
  const record = error as { status?: unknown; response?: { status?: unknown } };
  const status = typeof record.status === "number" ? record.status : record.response?.status;
  return typeof status === "number" ? status : null;
}

function reasonsOf(error: unknown): string[] {
  if (error === null || typeof error !== "object") return [];
  const record = error as {
    errors?: unknown;
    response?: { data?: { error?: { errors?: { reason?: unknown }[] } } };
  };
  const responseReasons = Array.isArray(record.response?.data?.error?.errors)
    ? record.response.data.error.errors.flatMap((item) =>
        typeof item.reason === "string" ? [item.reason] : [],
      )
    : [];
  const directReasons = Array.isArray(record.errors)
    ? record.errors.flatMap((item) =>
        item !== null &&
        typeof item === "object" &&
        "reason" in item &&
        typeof item.reason === "string"
          ? [item.reason]
          : [],
      )
    : [];
  return [...responseReasons, ...directReasons];
}

function toCalendarError(error: unknown): CalendarError {
  const status = statusOf(error);
  const reasons = reasonsOf(error);
  if (
    status === 429 ||
    (status === 403 &&
      reasons.some(
        (reason) => reason === "rateLimitExceeded" || reason === "userRateLimitExceeded",
      ))
  ) {
    return new CalendarError("gcal_rate_limited");
  }
  if (status === 401 || status === 403) return new CalendarError("gcal_forbidden");
  if (status === 404) return new CalendarError("gcal_not_found");
  return new CalendarError("gcal_unavailable");
}

function eventStart(data: calendar_v3.Schema$Event): Date | null {
  const raw = data.start?.dateTime ?? data.start?.date;
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Google Calendar adapter for the instance-wide service account. */
export function createGoogleCalendarClient(
  options: CreateGoogleCalendarClientOptions,
): CalendarClient {
  const auth = new JWT({
    email: options.clientEmail,
    key: options.privateKey,
    scopes: [...SCOPES],
  });
  // `rootUrl` exists for hermetic tests only. A nonexpiring fake access token
  // keeps those tests away from Google's token endpoint without changing production auth.
  if (options.rootUrl) {
    auth.credentials = {
      access_token: TEST_ACCESS_TOKEN,
      token_type: "Bearer",
      expiry_date: Date.now() + 3_600_000,
    };
  }
  const api = calendar({ version: "v3", auth });
  const log = options.logger.child({ component: "google-calendar" });
  const requestOptions = () => ({
    timeout: 15_000,
    ...(options.rootUrl ? { rootUrl: options.rootUrl } : {}),
  });

  async function call<T>(operation: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const mapped = toCalendarError(error);
      log.debug({ operation, code: mapped.code, status: statusOf(error) }, "calendar api error");
      throw mapped;
    }
  }

  return {
    getCalendar(calendarId) {
      return call("getCalendar", async () => {
        const response = await api.calendars.get({ calendarId }, requestOptions());
        return {
          summary: response.data.summary ?? "",
          timeZone: response.data.timeZone ?? "UTC",
        };
      });
    },

    async upsertEvent(calendarId, eventId, event) {
      try {
        await api.events.update(
          {
            calendarId,
            eventId,
            requestBody: { ...event, status: "confirmed" },
          },
          requestOptions(),
        );
        return;
      } catch (error) {
        if (statusOf(error) !== 404) {
          const mapped = toCalendarError(error);
          log.debug(
            { operation: "upsertEvent.update", code: mapped.code, status: statusOf(error) },
            "calendar api error",
          );
          throw mapped;
        }
      }

      await call("upsertEvent.insert", async () => {
        await api.events.insert(
          { calendarId, requestBody: { id: eventId, ...event } },
          requestOptions(),
        );
      });
    },

    deleteEvent(calendarId, eventId) {
      return call("deleteEvent", async () => {
        try {
          await api.events.delete({ calendarId, eventId }, requestOptions());
        } catch (error) {
          const status = statusOf(error);
          if (status !== 404 && status !== 410) throw error;
        }
      });
    },

    listOwnEvents(calendarId, range) {
      return call("listOwnEvents", async () => {
        const events: { eventId: string; start: Date }[] = [];
        let pageToken: string | undefined;
        do {
          const response = await api.events.list(
            {
              calendarId,
              privateExtendedProperty: ["tgap=1"],
              showDeleted: false,
              singleEvents: true,
              maxResults: 250,
              timeMin: range.timeMin.toISOString(),
              timeMax: range.timeMax.toISOString(),
              ...(pageToken ? { pageToken } : {}),
            },
            requestOptions(),
          );
          for (const item of response.data.items ?? []) {
            const start = eventStart(item);
            if (item.id && start) events.push({ eventId: item.id, start });
          }
          pageToken = response.data.nextPageToken ?? undefined;
        } while (pageToken);
        return events;
      });
    },
  };
}
