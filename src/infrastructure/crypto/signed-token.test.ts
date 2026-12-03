import { describe, expect, it } from "vitest";

import { createSignedTokenCodec } from "./signed-token.js";

const KEY = Buffer.alloc(32, 7);
const NOW = new Date("2026-01-01T00:00:00Z");
const LATER = new Date("2026-01-02T00:00:00Z");

function codec(purpose = "media-preview") {
  return createSignedTokenCodec(KEY, purpose);
}

describe("createSignedTokenCodec", () => {
  it("round-trips a payload", () => {
    const token = codec().sign("post-1", LATER);
    expect(codec().verify(token, NOW)).toEqual({ ok: true, value: "post-1" });
  });

  it("rejects a tampered payload, signature and expiry", () => {
    const token = codec().sign("post-1", LATER);
    const [payload, expiry, signature] = token.split(".");

    expect(codec().verify(`${payload}x.${expiry}.${signature}`, NOW)).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(codec().verify(`${payload}.${expiry}.${signature?.slice(1)}x`, NOW)).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(
      codec().verify(`${payload}.${Number.parseInt(expiry ?? "0", 36) + 1}.${signature}`, NOW),
    ).toEqual({
      ok: false,
      error: "invalid",
    });
  });

  it("reports a valid token after its expiry as expired", () => {
    const token = codec().sign("post-1", NOW);
    expect(codec().verify(token, NOW)).toEqual({ ok: false, error: "expired" });
  });

  it("rejects a token signed for another purpose", () => {
    const token = codec().sign("post-1", LATER);
    expect(codec("other-purpose").verify(token, NOW)).toEqual({ ok: false, error: "invalid" });
  });
});
