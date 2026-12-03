import { Writable } from "node:stream";

import { describe, expect, it } from "vitest";

import { createLogger } from "../../../infrastructure/logger/index.js";
import { createScheduleEvents, type ScheduleChangedEvent } from "./schedule-events.js";

function testLogger() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  return { logger: createLogger({ level: "warn", version: "test", destination }), lines };
}

const EVENT: ScheduleChangedEvent = {
  tenantId: "tenant",
  channelId: "channel",
  postId: "post",
  reason: "scheduled",
};

describe("createScheduleEvents", () => {
  it("notifies listeners and unsubscribes them", async () => {
    const { logger } = testLogger();
    const events = createScheduleEvents(logger);
    const seen: ScheduleChangedEvent[] = [];
    const unsubscribe = events.onScheduleChanged((event) => {
      seen.push(event);
    });

    await events.emit(EVENT);
    unsubscribe();
    await events.emit(EVENT);

    expect(seen).toEqual([EVENT]);
  });

  it("a throwing listener does not break other listeners", async () => {
    const { logger, lines } = testLogger();
    const events = createScheduleEvents(logger);
    const seen: string[] = [];
    events.onScheduleChanged(() => {
      throw new Error("boom");
    });
    events.onScheduleChanged(async () => {
      seen.push("second");
    });

    await events.emit(EVENT);

    expect(seen).toEqual(["second"]);
    expect(lines.join("")).toContain("schedule listener failed");
  });
});
