import { describe, expect, it } from "vitest";

import type { PostContentJson } from "../../posts/index.js";
import {
  appendAdLabel,
  renderAdLabel,
  renderDefaultAdLabel,
  validateLabelTemplate,
} from "./ad-label.js";

describe("renderDefaultAdLabel", () => {
  it("renders the legal name, INN and erid", () => {
    expect(
      renderDefaultAdLabel({
        legalName: "ООО Ромашка",
        advertiserName: "Ромашка",
        inn: "7707083893",
        erid: "2VtzqxYz1",
      }),
    ).toBe("Реклама. ООО Ромашка, ИНН 7707083893. erid: 2VtzqxYz1");
  });

  it("renders name only, empty values and erid only", () => {
    expect(renderDefaultAdLabel({ advertiserName: "Ромашка" })).toBe("Реклама. Ромашка");
    expect(renderDefaultAdLabel({})).toBe("Реклама");
    expect(renderDefaultAdLabel({ erid: "abc123" })).toBe("Реклама. erid: abc123");
  });
});

describe("renderAdLabel", () => {
  const values = {
    legalName: "ООО Ромашка",
    advertiserName: "Ромашка",
    inn: "7707083893",
    erid: "abc123",
  };

  it("uses a complete custom template", () => {
    expect(renderAdLabel("Ad by {advertiser}, INN {inn}, {erid}", values)).toBe(
      "Ad by Ромашка, INN 7707083893, abc123",
    );
  });

  it("falls back when a placeholder value is missing", () => {
    const { inn: _inn, ...withoutInn } = values;
    expect(renderAdLabel("{advertiser}, ИНН {inn}", withoutInn)).toBe(
      "Реклама. ООО Ромашка. erid: abc123",
    );
  });

  it("rejects an unknown placeholder", () => {
    expect(validateLabelTemplate("{brand}").ok).toBe(false);
    expect(validateLabelTemplate("{advertiser}").ok).toBe(true);
  });
});

describe("appendAdLabel", () => {
  function content(text: string): PostContentJson {
    return {
      version: 1,
      text,
      entities: [{ type: "bold", offset: 0, length: Math.min(4, text.length) }],
      media: [],
      linkPreview: null,
      buttons: [],
      showCaptionAboveMedia: false,
      meta: { sourceMessageIds: [], mediaGroupId: null },
    };
  }

  it("keeps entity offsets and adds a blank line", () => {
    const before = content("Bold text");
    const after = appendAdLabel(before, "Реклама");
    expect(after.text).toBe("Bold text\n\nРеклама");
    expect(after.entities).toEqual(before.entities);
  });

  it("uses the label as the whole text when empty", () => {
    expect(appendAdLabel(content(""), "Реклама").text).toBe("Реклама");
  });
});
