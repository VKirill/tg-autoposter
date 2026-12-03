import { describe, expect, it } from "vitest";

import { DomainError, MINUTE_MS, TimeoutError } from "../../../shared/index.js";
import { classifyFailure, evaluateBacklog, evaluateHeartbeat } from "./alert-rules.js";

describe("classifyFailure", () => {
  it.each([
    [{ name: "GrammyError", error_code: 403 }, "tg_403"],
    [{ name: "HttpError", message: "connect failed" }, "tg_network"],
    [new DomainError("rights_missing", "channels-rights-missing"), "rights_missing"],
    [{ name: "UnrecoverableError", message: "bot_unavailable" }, "bot_unavailable"],
    [{ name: "UnrecoverableError", message: "Some text" }, "unrecoverable"],
    [new TimeoutError("probe", 1000), "timeout"],
    [new Error("a message with spaces"), "Error"],
  ])("classifies %o as %s", (error, expected) => {
    expect(classifyFailure(error)).toBe(expected);
  });

  it("never copies a message with spaces", () => {
    const error = new Error("post text must not leak");
    error.name = "custom failure";
    expect(classifyFailure(error)).toBe("Error");
  });
});

describe("evaluateBacklog", () => {
  const t0 = 1_000_000;
  const initial = { since: null, alerted: false };

  it("alerts once after ten minutes over the threshold and resolves once", () => {
    let evaluation = evaluateBacklog(initial, 1_001, t0);
    expect(evaluation.action).toBe("none");
    expect(evaluation.state).toEqual({ since: t0, alerted: false });

    evaluation = evaluateBacklog(evaluation.state, 1_001, t0 + 9 * MINUTE_MS);
    expect(evaluation.action).toBe("none");

    evaluation = evaluateBacklog(evaluation.state, 1_001, t0 + 10 * MINUTE_MS);
    expect(evaluation.action).toBe("alert");
    expect(evaluation.state).toEqual({ since: t0, alerted: true });

    evaluation = evaluateBacklog(evaluation.state, 1_001, t0 + 11 * MINUTE_MS);
    expect(evaluation.action).toBe("none");

    evaluation = evaluateBacklog(evaluation.state, 900, t0 + 12 * MINUTE_MS);
    expect(evaluation.action).toBe("resolve");
    expect(evaluation.state).toEqual({ since: null, alerted: false });

    evaluation = evaluateBacklog(evaluation.state, 900, t0 + 13 * MINUTE_MS);
    expect(evaluation.action).toBe("none");
  });

  it("resets the episode when waiting dips before the duration", () => {
    let evaluation = evaluateBacklog(initial, 1_001, t0);
    evaluation = evaluateBacklog(evaluation.state, 900, t0 + 9 * MINUTE_MS);
    expect(evaluation.action).toBe("none");
    expect(evaluation.state).toEqual({ since: null, alerted: false });

    evaluation = evaluateBacklog(evaluation.state, 1_001, t0 + 10 * MINUTE_MS);
    expect(evaluation.state).toEqual({ since: t0 + 10 * MINUTE_MS, alerted: false });
    expect(evaluation.action).toBe("none");
  });
});

describe("evaluateHeartbeat", () => {
  const t0 = 1_000_000;
  const initial = { missingSince: null, alerted: false };

  it("ignores fresh and briefly stale heartbeats, alerts at 120 seconds, restores once", () => {
    const heartbeat = new Date(t0);
    let evaluation = evaluateHeartbeat(initial, heartbeat, t0);
    expect(evaluation.action).toBe("none");
    expect(evaluation.state).toEqual(initial);

    evaluation = evaluateHeartbeat(evaluation.state, heartbeat, t0 + 60_000);
    expect(evaluation.action).toBe("none");
    expect(evaluation.state).toEqual(initial);

    evaluation = evaluateHeartbeat(evaluation.state, heartbeat, t0 + 120_000);
    expect(evaluation.action).toBe("missing");
    expect(evaluation.state).toEqual({ missingSince: t0, alerted: true });

    evaluation = evaluateHeartbeat(evaluation.state, new Date(t0 + 120_000), t0 + 121_000);
    expect(evaluation.action).toBe("restored");
    expect(evaluation.state).toEqual(initial);
  });

  it("counts a completely absent heartbeat from the first missing observation", () => {
    let evaluation = evaluateHeartbeat(initial, null, t0);
    expect(evaluation.action).toBe("none");
    expect(evaluation.state).toEqual({ missingSince: t0, alerted: false });

    evaluation = evaluateHeartbeat(evaluation.state, null, t0 + 119_000);
    expect(evaluation.action).toBe("none");

    evaluation = evaluateHeartbeat(evaluation.state, null, t0 + 120_000);
    expect(evaluation.action).toBe("missing");
  });
});
