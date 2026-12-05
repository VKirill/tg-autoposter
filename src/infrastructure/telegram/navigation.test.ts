import { describe, expect, it, vi } from "vitest";

import type { BotConversationContext } from "./context.js";
import {
  answerStaleCallback,
  backRow,
  cancelRow,
  CANCEL_CALLBACK,
  MAIN_MENU_CALLBACK,
  mainMenuButton,
  mainMenuRow,
  withMainMenu,
} from "./navigation.js";

const t = (key: string) => `<${key}>`;

describe("navigation keyboard rows", () => {
  it("builds main-menu, cancel and back rows", () => {
    const mainMenu = { text: "<common-btn-main-menu>", callback_data: MAIN_MENU_CALLBACK };
    expect(mainMenuButton(t)).toEqual(mainMenu);
    expect(mainMenuRow(t)).toEqual([mainMenu]);
    expect(cancelRow(t)).toEqual([{ text: "<common-btn-cancel>", callback_data: CANCEL_CALLBACK }]);
    expect(cancelRow(t, "x|cancel")).toEqual([
      { text: "<common-btn-cancel>", callback_data: "x|cancel" },
    ]);
    expect(backRow(t, "x|back")).toEqual([{ text: "<common-btn-back>", callback_data: "x|back" }]);
    expect(backRow(t, "x|back", "custom-back")).toEqual([
      { text: "<custom-back>", callback_data: "x|back" },
    ]);
  });

  it("appends the main-menu row only once", () => {
    const markup = { inline_keyboard: [[{ text: "Action", callback_data: "x|action" }]] };
    const once = withMainMenu(markup, t);
    const twice = withMainMenu(once, t);

    expect(markup.inline_keyboard).toHaveLength(1);
    expect(once.inline_keyboard).toHaveLength(2);
    expect(twice.inline_keyboard).toHaveLength(2);
    expect(
      twice.inline_keyboard
        .flat()
        .filter(
          (button) => "callback_data" in button && button.callback_data === MAIN_MENU_CALLBACK,
        ),
    ).toHaveLength(1);
  });

  it("leaves a markup with an existing main-menu button unchanged", () => {
    const markup = {
      inline_keyboard: [[{ text: "Home", callback_data: MAIN_MENU_CALLBACK }]],
    };
    expect(withMainMenu(markup, t)).toBe(markup);
  });
});

describe("answerStaleCallback", () => {
  function context(callbackQuery?: { data: string }, answerError?: unknown) {
    const answerCallbackQuery = answerError
      ? vi.fn().mockRejectedValue(answerError)
      : vi.fn().mockResolvedValue(undefined);
    const debug = vi.fn();
    const ctx = {
      callbackQuery,
      answerCallbackQuery,
      log: { debug },
      t,
    } as unknown as BotConversationContext;
    return { ctx, answerCallbackQuery, debug };
  }

  it("answers a callback query and logs only the callback prefix", async () => {
    const { ctx, answerCallbackQuery, debug } = context({ data: "ai|42|secret-payload" });

    await answerStaleCallback(ctx);

    expect(answerCallbackQuery).toHaveBeenCalledWith({ text: "<common-dialog-active>" });
    expect(debug).toHaveBeenCalledWith({ dataPrefix: "ai" }, "stale button during dialog");
  });

  it("does nothing without a callback query", async () => {
    const { ctx, answerCallbackQuery, debug } = context();

    await answerStaleCallback(ctx);

    expect(answerCallbackQuery).not.toHaveBeenCalled();
    expect(debug).not.toHaveBeenCalled();
  });

  it("swallows an expired callback answer", async () => {
    const { ctx } = context({ data: "bc|0|n" }, new Error("query is too old"));

    await expect(answerStaleCallback(ctx)).resolves.toBeUndefined();
  });
});
