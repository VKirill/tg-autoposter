import { describe, expect, it } from "vitest";

import { DomainError } from "./domain-error.js";
import { err, isErr, isOk, mapResult, ok, unwrap, type Result } from "./result.js";

describe("Result", () => {
  it("builds ok and err values", () => {
    expect(ok(1)).toEqual({ ok: true, value: 1 });
    expect(err("bad")).toEqual({ ok: false, error: "bad" });
  });

  it("narrows with isOk and isErr", () => {
    const success: Result<number, string> = ok(2);
    const failure: Result<number, string> = err("nope");
    expect(isOk(success)).toBe(true);
    expect(isErr(success)).toBe(false);
    expect(isOk(failure)).toBe(false);
    expect(isErr(failure)).toBe(true);
  });

  it("maps only successful results", () => {
    expect(mapResult(ok(2), (value) => value * 10)).toEqual(ok(20));
    const failure: Result<number, string> = err("nope");
    expect(mapResult<number, number, string>(failure, (value) => value * 10)).toBe(failure);
  });

  it("unwraps values and throws errors", () => {
    expect(unwrap(ok("value"))).toBe("value");
    const domainError = new DomainError("post_not_found", "post.not-found", { postId: "p1" });
    expect(() => unwrap(err(domainError))).toThrow(domainError);
    expect(() => unwrap(err("plain"))).toThrow("plain");
  });
});

describe("DomainError", () => {
  it("keeps code, message key and frozen params, and uses the subclass name", () => {
    class PostNotFoundError extends DomainError {
      constructor(postId: string) {
        super("post_not_found", "post.not-found", { postId });
      }
    }
    const error = new PostNotFoundError("p1");
    expect(error).toBeInstanceOf(DomainError);
    expect(error.name).toBe("PostNotFoundError");
    expect(error.code).toBe("post_not_found");
    expect(error.messageKey).toBe("post.not-found");
    expect(error.params).toEqual({ postId: "p1" });
    expect(Object.isFrozen(error.params)).toBe(true);
  });
});
