import type { BotContext } from "./context.js";

/** A button of the main menu contributed by a module. */
export interface MenuSection {
  readonly id: string;
  readonly order: number;
  /** Locale key of the button label. */
  readonly labelKey: string;
  /** Callback data sent when the button is pressed. */
  readonly callback: string;
  visible(ctx: BotContext): boolean | Promise<boolean>;
}

export interface MenuRegistry {
  add(sections: readonly MenuSection[]): void;
  /** Sections sorted by `order`. */
  list(): readonly MenuSection[];
}

export function createMenuRegistry(): MenuRegistry {
  const sections = new Map<string, MenuSection>();
  return {
    add(next) {
      for (const section of next) {
        if (sections.has(section.id)) throw new Error(`duplicate menu section ${section.id}`);
        sections.set(section.id, section);
      }
    },
    list() {
      return [...sections.values()].sort((a, b) => a.order - b.order);
    },
  };
}
