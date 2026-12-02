---
name: telegram-posting-bot
description: Telegram Bot API and grammY rules for a multi-tenant channel autoposting service (many tenant bots, per-bot webhooks, scheduled channel posts). Use when writing or reviewing code that publishes, pins, unpins, edits or deletes channel posts, builds inline buttons or callback handlers, handles join requests, creates or connects tenant bots (managed bots or BotFather tokens), sends Stars invoices, validates Mini App initData, or handles 429 flood limits.
argument-hint: "[topic: limits|publish|delete|buttons|join|tenants|payments|miniapp|flood]"
metadata:
  author: tg-autoposter
  version: "1.0"
  category: telegram
  sources: "Bot API 10.5 (core.telegram.org/bots/api, checked 2026-12-02), Bot FAQ, Stars payments, Mini Apps, grammY docs"
---

# Telegram Posting Bot

Rules for TG Autoposter code that talks to Telegram. Every number below comes from the official Bot API page (version 10.5) or grammY docs; details and quotes are in [references/GUIDE.md](references/GUIDE.md), code in [references/EXAMPLES.md](references/EXAMPLES.md).

Telegram changes often. If a rule matters for a design decision, re-check the method on https://core.telegram.org/bots/api before relying on it.

## Hard limits to design around

| Limit | Value | What the code must do |
|---|---|---|
| Message text | 1–4096 characters after entities parsing | Validate before scheduling |
| Media caption | 0–1024 characters after entities parsing | Offer: shorten, move text into a text message with a link preview, or send a rich message |
| Album (`sendMediaGroup`) | 2–10 items; documents and audio only with the same type | Split or reject larger albums |
| Delete (`deleteMessage`) | only messages sent less than 48 hours ago | Schedule delete jobs ≤ 48 h; later deletes become reminders to a human |
| Batch delete (`deleteMessages`) | 1–100 ids, missing ids skipped | Use for album deletes |
| Callback answer text | 0–200 characters | Longer hidden text goes to the bot's private chat via `t.me/<bot>?start=<payload>` |
| Download via cloud Bot API (`getFile`) | up to 20 MB | Use a Local Bot API Server for bigger media |
| Upload via Local Bot API Server | up to 2000 MB, no download limit | Run `telegram-bot-api` for media processing |
| Join request DM (`user_chat_id`) | usable for 5 minutes, until the request is processed | Send the welcome right in the `chat_join_request` handler |
| Pending updates | kept at most 24 hours | Alert if a tenant webhook is failing |
| Pre-checkout answer | within 10 seconds | Answer `pre_checkout_query` before any slow work |

## Rights the bot needs (check before every action)

- Post in a channel: `can_post_messages`. Delete own channel posts: same right; delete any message: `can_delete_messages`.
- Pin/unpin in a channel: `can_edit_messages`; in a group: `can_pin_messages`.
- Join requests (receive updates, approve, decline): `can_invite_users`.
- Welcome messages: `can_send_welcome_messages` (Bot API 10.3).

Re-check rights with `getChatMember(chat, botId)` before publishing; if a right is missing, fail the job with a tenant-visible reason instead of retrying forever.

## Publishing rules

1. Store post content as structured data (text, `entities`, media `file_id`s, buttons, `link_preview_options`), never as rendered HTML.
2. Copy the editor's draft to the channel with `copyMessage`/`copyMessages` or re-send from stored data; both keep formatting. `copyMessage` cannot copy service, paid media, giveaway, invoice or widget messages.
3. For long text with one image, send a text message (up to 4096) with `link_preview_options: { url, prefer_large_media, show_above_text }` instead of a captioned photo.
4. Forum topics: pass `message_thread_id`.
5. `protect_content` blocks forwarding and saving; `disable_notification` sends silently. In channels, pin notifications are always disabled.
6. Every publish job is idempotent: store returned `message_id`s in the same transaction that marks the post published; a retried job that finds ids must not send again.

## Tenant bots

- Prefer **managed bots** (Bot API 10.x): enable bot management for the service bot (`can_manage_bots` in `setMySettings` or the @BotFather Mini App), show a reply keyboard button with `request_managed_bot` (private chats only), receive the `managed_bot` update, then obtain the token by calling `getManagedBotToken(user_id)`. Rotate with `replaceManagedBotToken`.
- Fallback: the tenant pastes a @BotFather token. Validate with `getMe`, then `setWebhook`.
- One webhook URL per tenant bot, with `secret_token`; reject requests whose `X-Telegram-Bot-Api-Secret-Token` header does not match.
- Tokens are secrets: encrypt at rest, never log them, never put them in job payloads (pass the bot id).
- A token connected to two services breaks both (each `setWebhook` overrides the other).

## Webhooks and long work

- grammY `webhookCallback` times out after 10 s by default; Telegram then re-sends the update, possibly dozens of times. Keep handlers short: write to the database, enqueue a BullMQ job, answer.
- Telegram delivers updates of one chat in order and of different chats concurrently. Guard per-chat state (drafts, conversations) against write-after-read races.
- Updates carry `update_id`; deduplicate when a handler has side effects.

## Flood limits

- Use `@grammyjs/auto-retry` on every bot's `api`: it waits `retry_after` on 429 and retries 5xx/network errors. grammY recommends it over `transformer-throttler`.
- Known limits (Bot FAQ): ~1 message/s per chat (short bursts allowed), 20 messages/min per group, ~30 messages/s for bulk notifications per bot; about 20 edits/min per group is known outside the docs. Exact limits are unspecified, so never rely on fixed throttling alone.
- Broadcasts: send, on 429 wait and retry; plan them as long-running BullMQ jobs with a per-bot limiter. Paid broadcasts (up to 1000/s) need 100,000 Stars and 100,000 MAU.
- In job workers set `maxDelaySeconds` so a huge `retry_after` fails the attempt and BullMQ reschedules it instead of blocking a worker.

## Conversations (multi-step editor flows)

The `@grammyjs/conversations` plugin replays the function from the start on every update. Wrap anything non-deterministic or with side effects in `conversation.external(...)` (database calls, `Date.now()`, `Math.random()`, queue writes). Otherwise jobs get enqueued once per replay.

## Payments (subscriptions)

- Digital goods and services sold in a bot must be paid in Telegram Stars: `sendInvoice` with `currency: "XTR"` and empty `provider_token`.
- Flow: `pre_checkout_query` → `answerPreCheckoutQuery` within 10 s → `successful_payment` → grant access.
- Support `/paysupport`; refunds via `refundStarPayment`.

## Mini App authentication

Validate `initData` on the server: `secret_key = HMAC_SHA256(<bot_token>, "WebAppData")`, compare `hex(HMAC_SHA256(data_check_string, secret_key))` with `hash`; also check `auth_date` freshness. For third parties without the token, verify the Ed25519 `signature` with Telegram's public key. Use the token of the bot that opened the Mini App (the tenant bot).

## Things to verify in a test channel before building on them

- Ephemeral replies to callback queries (Bot API 10.3–10.4) are documented for "any chat except channel direct messages chats"; confirm they work under a channel post before using them for hidden continuations.
- `sendRichMessage` (rich messages with headings, tables, galleries) to channels: confirm length limits and client rendering before offering it as the "long post" format.

## Review checklist

- [ ] No handler does slow work inside the webhook; jobs are enqueued
- [ ] Every Telegram call goes through a per-tenant `Bot`/`Api` with auto-retry
- [ ] Captions ≤ 1024, texts ≤ 4096, albums 2–10 validated before scheduling
- [ ] Delete jobs never scheduled later than 48 h after publish without a human fallback
- [ ] Rights checked before publish, pin, delete, join-request actions
- [ ] Publish job is idempotent and stores message ids atomically
- [ ] Tokens never logged or put in job data; webhook secret checked
- [ ] Conversation side effects wrapped in `conversation.external`
- [ ] `pre_checkout_query` answered within 10 s
