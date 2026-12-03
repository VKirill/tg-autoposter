import { describe, expect, it } from "vitest";

import { createMenuRegistry, type MenuSection } from "./menu-registry.js";

function section(id: string, order: number): MenuSection {
  return { id, order, labelKey: `x-${id}`, callback: `m|${id}|0`, visible: () => true };
}

describe("createMenuRegistry", () => {
  it("lists sections sorted by order", () => {
    const registry = createMenuRegistry();
    registry.add([section("posts", 20), section("channels", 10)]);
    registry.add([section("help", 90)]);
    expect(registry.list().map((entry) => entry.id)).toEqual(["channels", "posts", "help"]);
  });

  it("rejects duplicate ids", () => {
    const registry = createMenuRegistry();
    registry.add([section("posts", 20)]);
    expect(() => registry.add([section("posts", 30)])).toThrow("duplicate menu section posts");
  });
});
