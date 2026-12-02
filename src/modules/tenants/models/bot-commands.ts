/** Commands shown in every tenant bot's menu; later phases append their own. */
export interface BotCommandSpec {
  readonly command: string;
  readonly descriptionKey: string;
}

export const BOT_COMMANDS: readonly BotCommandSpec[] = [
  { command: "start", descriptionKey: "tenants-cmd-start" },
  { command: "bot", descriptionKey: "tenants-cmd-bot" },
  { command: "updatebot", descriptionKey: "tenants-cmd-updatebot" },
  { command: "lang", descriptionKey: "tenants-cmd-lang" },
];
