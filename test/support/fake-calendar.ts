import {
  CalendarError,
  type CalendarClient,
  type CalendarEventInput,
} from "../../src/infrastructure/google/index.js";

export type FakeCalendarMode = "ok" | "forbidden" | "not_found" | "rate_limited";

export interface FakeCalendarCall {
  readonly method:
    "calendars.get" | "events.insert" | "events.update" | "events.delete" | "events.list";
  readonly calendarId: string;
  readonly eventId?: string;
  readonly event?: CalendarEventInput;
}

export interface FakeCalendarEvent {
  readonly id: string;
  readonly start: Date;
  readonly body?: CalendarEventInput;
  readonly own: boolean;
}

interface FakeCalendar {
  readonly id: string;
  summary: string;
  timeZone: string;
  mode: FakeCalendarMode;
  readonly events: Map<string, FakeCalendarEvent>;
}

export interface FakeCalendarClient {
  readonly client: CalendarClient;
  readonly calls: readonly FakeCalendarCall[];
  addCalendar(input: {
    id: string;
    summary: string;
    timeZone?: string;
    mode?: FakeCalendarMode;
  }): void;
  setMode(calendarId: string, mode: FakeCalendarMode): void;
  seedEvent(calendarId: string, event: FakeCalendarEvent): void;
  event(calendarId: string, eventId: string): FakeCalendarEvent | undefined;
  events(calendarId: string): readonly FakeCalendarEvent[];
  clearCalls(): void;
}

function errorOf(mode: FakeCalendarMode): CalendarError | null {
  if (mode === "forbidden") return new CalendarError("gcal_forbidden");
  if (mode === "not_found") return new CalendarError("gcal_not_found");
  if (mode === "rate_limited") return new CalendarError("gcal_rate_limited");
  return null;
}

/** In-memory `CalendarClient`; insert/update entries mirror the effective Google write. */
export function createFakeCalendar(): FakeCalendarClient {
  const calendars = new Map<string, FakeCalendar>();
  const calls: FakeCalendarCall[] = [];

  function calendarOf(calendarId: string): FakeCalendar {
    const calendar = calendars.get(calendarId);
    if (!calendar) throw new CalendarError("gcal_not_found");
    const failure = errorOf(calendar.mode);
    if (failure) throw failure;
    return calendar;
  }

  const client: CalendarClient = {
    async getCalendar(calendarId) {
      calls.push({ method: "calendars.get", calendarId });
      const calendar = calendarOf(calendarId);
      return { summary: calendar.summary, timeZone: calendar.timeZone };
    },

    async upsertEvent(calendarId, eventId, event) {
      const calendar = calendarOf(calendarId);
      const existed = calendar.events.has(eventId);
      calls.push({
        method: existed ? "events.update" : "events.insert",
        calendarId,
        eventId,
        event,
      });
      calendar.events.set(eventId, {
        id: eventId,
        start: new Date(event.start.dateTime),
        body: event,
        own: true,
      });
    },

    async deleteEvent(calendarId, eventId) {
      calls.push({ method: "events.delete", calendarId, eventId });
      const calendar = calendarOf(calendarId);
      calendar.events.delete(eventId);
    },

    async listOwnEvents(calendarId, range) {
      calls.push({ method: "events.list", calendarId });
      const calendar = calendarOf(calendarId);
      return [...calendar.events.values()]
        .filter(
          (event) =>
            event.own &&
            event.start.getTime() >= range.timeMin.getTime() &&
            event.start.getTime() < range.timeMax.getTime(),
        )
        .map((event) => ({ eventId: event.id, start: event.start }));
    },
  };

  return {
    client,
    calls,
    addCalendar(input) {
      calendars.set(input.id, {
        id: input.id,
        summary: input.summary,
        timeZone: input.timeZone ?? "UTC",
        mode: input.mode ?? "ok",
        events: new Map(),
      });
    },
    setMode(calendarId, mode) {
      const calendar = calendars.get(calendarId);
      if (!calendar) throw new Error(`fake calendar ${calendarId} missing`);
      calendar.mode = mode;
    },
    seedEvent(calendarId, event) {
      const calendar = calendars.get(calendarId);
      if (!calendar) throw new Error(`fake calendar ${calendarId} missing`);
      calendar.events.set(event.id, event);
    },
    event(calendarId, eventId) {
      return calendars.get(calendarId)?.events.get(eventId);
    },
    events(calendarId) {
      return [...(calendars.get(calendarId)?.events.values() ?? [])];
    },
    clearCalls() {
      calls.length = 0;
    },
  };
}
