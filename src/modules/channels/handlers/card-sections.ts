import type { BotConversationContext } from "../../../infrastructure/telegram/index.js";

/** An extra button on the channel card, added by another module (templates, audience, …). */
export interface ChannelCardSection {
  readonly id: string;
  readonly order: number;
  readonly labelKey: string;
  callbackData(channelNo: number): string;
  visible?(ctx: BotConversationContext, channelId: string): Promise<boolean>;
}

export interface ChannelCardSections {
  register(section: ChannelCardSection): void;
  /** Sections sorted by `order`. */
  list(): readonly ChannelCardSection[];
}

export function createChannelCardSections(): ChannelCardSections {
  const sections: ChannelCardSection[] = [];
  return {
    register(section) {
      if (sections.some((existing) => existing.id === section.id)) {
        throw new Error(`channel card section "${section.id}" is already registered`);
      }
      sections.push(section);
      sections.sort((a, b) => a.order - b.order);
    },
    list: () => sections,
  };
}
