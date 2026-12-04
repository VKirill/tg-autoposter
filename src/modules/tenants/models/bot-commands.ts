/** Commands shown in every tenant bot's menu. */
export interface BotCommandSpec {
  readonly command: string;
  readonly descriptionKey: string;
}

export const BOT_COMMANDS: readonly BotCommandSpec[] = [
  { command: "start", descriptionKey: "tenants-cmd-start" },
  { command: "newpost", descriptionKey: "tenants-cmd-newpost" },
  { command: "schedule", descriptionKey: "tenants-cmd-schedule" },
  { command: "notes", descriptionKey: "tenants-cmd-notes" },
  { command: "channels", descriptionKey: "tenants-cmd-channels" },
  { command: "addchannel", descriptionKey: "tenants-cmd-addchannel" },
  { command: "addgroup", descriptionKey: "tenants-cmd-addgroup" },
  { command: "team", descriptionKey: "tenants-cmd-team" },
  { command: "settings", descriptionKey: "tenants-cmd-settings" },
  { command: "statistic", descriptionKey: "tenants-cmd-statistic" },
  { command: "advertisers", descriptionKey: "tenants-cmd-advertisers" },
  { command: "broadcast", descriptionKey: "tenants-cmd-broadcast" },
  { command: "updatebot", descriptionKey: "tenants-cmd-updatebot" },
  { command: "lang", descriptionKey: "tenants-cmd-lang" },
  { command: "help", descriptionKey: "tenants-cmd-help" },
  { command: "cancel", descriptionKey: "tenants-cmd-cancel" },
];

/** Extra commands visible only to instance admins in their own chats. */
export const ADMIN_COMMANDS: readonly BotCommandSpec[] = [
  { command: "admin", descriptionKey: "tenants-cmd-admin" },
];
