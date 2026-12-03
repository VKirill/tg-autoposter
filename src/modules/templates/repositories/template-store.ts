import type { Database } from "../../../infrastructure/db/index.js";
import type { PostDefaultsValue } from "../models/template-values.js";
import type { ChannelTemplateRow, PostDefaultsRow } from "../schema.js";
import { postDefaultsRepository } from "./post-defaults-repository.js";
import { postKeyboardRepository, type StoreKeyboardInput } from "./post-keyboard-repository.js";
import { templateRepository, type TemplateKey, type TemplatePatch } from "./template-repository.js";

/** What the template service stores; an in-memory version backs its unit tests. */
export interface TemplateStore {
  findTemplate(key: TemplateKey): Promise<ChannelTemplateRow | null>;
  upsertTemplate(key: TemplateKey, patch: TemplatePatch): Promise<ChannelTemplateRow>;
  findDefaults(key: TemplateKey): Promise<PostDefaultsRow | null>;
  upsertDefaults(
    key: TemplateKey,
    values: { options: PostDefaultsValue; templateEnabled: boolean },
  ): Promise<PostDefaultsRow>;
  storeKeyboard(input: StoreKeyboardInput): Promise<void>;
  initCounters(input: {
    postId: string;
    tenantId: string;
    emojis: readonly string[];
  }): Promise<void>;
}

export function createTemplateStore(db: Database): TemplateStore {
  return {
    findTemplate: (key) => templateRepository.find(db, key),
    upsertTemplate: (key, patch) => templateRepository.upsert(db, key, patch),
    findDefaults: (key) => postDefaultsRepository.find(db, key),
    upsertDefaults: (key, values) => postDefaultsRepository.upsert(db, key, values),
    storeKeyboard: (input) => postKeyboardRepository.store(db, input),
    initCounters: (input) => postKeyboardRepository.initCounters(db, input),
  };
}
