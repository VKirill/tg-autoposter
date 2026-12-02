# Telegram Posting Bot — Knowledge Base

Collected on 2026-12-02 from official sources (listed at the bottom). Bot API version at that date: **10.5**. Quotes are verbatim; everything else is a direct summary of the source.

## 1. Message content limits

- `sendMessage.text`: "Text of the message to be sent, 1-4096 characters after entities parsing".
- Media captions (`sendPhoto`, `sendVideo`, `sendAnimation`, `sendAudio`, `sendDocument`, …): "0-1024 characters after entities parsing".
- `sendMediaGroup.media`: "must include 2-10 items". "Documents and audio files can only be grouped in an album with messages of the same type."
- `LinkPreviewOptions` fields: `is_disabled`, `url` ("URL to use for the link preview. If empty, then the first URL found in the message text will be used"), `prefer_small_media`, `prefer_large_media` (both "ignored if the URL isn't explicitly specified or media size change isn't supported for the preview"), `show_above_text` ("True, if the link preview must be shown above the message text; otherwise, the link preview will be shown below the message text").
- `protect_content`: "Protects the contents of the sent message from forwarding and saving".
- `pinChatMessage.disable_notification`: "Notifications are always disabled in channels and private chats."
- Forum topics: `message_thread_id` — "Unique identifier for the target message thread (topic) of a forum; for forum supergroups and private chats of bots with forum topic mode enabled only".

### Rich messages (Bot API 10.1–10.5)

`sendRichMessage` sends messages with block formatting (paragraphs, section headings, lists, tables, details, collages, slideshows, maps, formulas, buttons). "If the message contains a block with a media element, then the bot must have the right to send the media to the chat." `chat_id` accepts a channel username. The docs do not state the length limit on the method itself; verify in a test channel before offering rich messages as the long-post format.

## 2. Copying, editing, deleting

- `copyMessage`: "Service messages, paid media messages, giveaway messages, giveaway winners messages, invoice messages, and widget messages can't be copied." The copy "doesn't have a link to the original message".
- `copyMessages`: like `copyMessage` for several ids; missing or uncopyable messages are skipped.
- `editMessageMedia`: if the message is part of an album, it "can be edited only to an audio for audio albums, only to a document for document albums and to a photo, a live photo, or a video otherwise".
- `deleteMessage` limitations:
  - "A message can only be deleted if it was sent less than 48 hours ago."
  - "Bots granted can_post_messages permissions can delete outgoing messages in channels."
  - "If the bot has the can_delete_messages administrator right in a supergroup or a channel, it can delete any message there."
  - "Service messages about a supergroup, channel, or forum topic creation can't be deleted."
- `deleteMessages`: "1-100 identifiers"; "If some of the specified messages can't be found, they are skipped."

## 3. Administrator rights

- Pin/unpin: "the bot must be an administrator with the 'can_pin_messages' right or the 'can_edit_messages' right to pin messages in groups and channels respectively".
- Join requests: `approveChatJoinRequest` / `declineChatJoinRequest` — "The bot must be an administrator in the chat for this to work and must have the can_invite_users administrator right." The `chat_join_request` update: "The bot must have the can_invite_users administrator right in the chat to receive these updates."
- `can_send_welcome_messages` (added in 10.3): "True, if the administrator can manage chat welcome messages or directly send them in the case of bots".

## 4. Join requests

`ChatJoinRequest.user_chat_id`: "Identifier of a private chat with the user who sent the join request. … it has at most 52 significant bits, so a 64-bit integer or double-precision float type is safe for storing this identifier. The bot can use this identifier for 5 minutes to send messages until the join request is processed, assuming no other administrator contacted the user."

Store Telegram ids as `bigint` in PostgreSQL.

## 5. Inline buttons and callbacks

- `answerCallbackQuery.text`: "Text of the notification. If not specified, nothing will be shown to the user, 0-200 characters." `show_alert` shows an alert instead of a top notification.
- Redirect pattern: "you may use links like t.me/your_bot?start=XXXX that open your bot with a parameter."
- Bot API 10.3: `InlineKeyboardButton.disabled` (`DisabledButton`) exists.
- Ephemeral messages (10.2–10.4): bots can send messages visible only to one user; 10.4 allowed "ephemeral replies to callback queries in any chat except channel direct messages chats" via `ephemeral_message_parameters.callback_query_id`. Behaviour under channel posts is not described explicitly — test it.

## 6. Files and the Local Bot API Server

- Cloud API `getFile`: "bots can download files of up to 20MB in size". The download link is valid for at least 1 hour.
- A Local Bot API Server lets the bot "Download files without a size limit", "Upload files up to 2000 MB", "Upload files using their local path and the file URI scheme", "Use an HTTP URL for the webhook", use any local IP and port for the webhook, set `max_webhook_connections` up to 100000, and receive an absolute local `file_path` from `getFile`.
- Source code: `telegram-bot-api` (linked from the Bot API page).

## 7. Updates and webhooks

- `setWebhook.secret_token`: requests then carry the header `X-Telegram-Bot-Api-Secret-Token`.
- `max_connections`: 1–100, default 40.
- `allowed_updates`: an empty list means all types except `chat_member`, `message_reaction`, `message_reaction_count` — request those explicitly if needed.
- "Incoming updates are stored on the server until the bot receives them either way, but they will not be kept longer than 24 hours."
- grammY: `webhookCallback` has a 10-second internal timeout. If handling is slower, Telegram re-sends the update, "your bot will not just see the update two times, but a few dozen times". Recommended fix: "use a queue".
- grammY: "Telegram will deliver updates from the same chat in sequence, but updates from different chats concurrently." Concurrent processing can cause write-after-read hazards in sessions; `sequentialize()` from `@grammyjs/runner` solves it for polling.

## 8. Flood limits

Bot FAQ:
- "In a single chat, avoid sending more than one message per second. We may allow short bursts that go over this limit, but eventually you'll begin receiving 429 errors."
- "In a group, bots are not be able to send more than 20 messages per minute."
- "For bulk notifications, bots are not able to broadcast more than about 30 messages per second, unless they enable paid broadcasts to increase the limit."
- Paid broadcasts: up to 1000 messages/s, 0.1 Star per message above 30/s; requires at least 100,000 Stars on the balance and at least 100,000 monthly active users.

grammY "Flood Limits":
- Exact limits "are unspecified". Any request can return 429 with `retry_after`. "There is only one correct way": wait the given seconds and retry.
- Known outside the docs: "bots can only do up to 20 message edits in a minute per group chat".
- "hitting rate limits does not lead to bans. Ignoring them does."
- Throttling by fixed numbers is discouraged; `auto-retry` is recommended over `transformer-throttler`.

`@grammyjs/auto-retry` options: `maxRetryAttempts`, `maxDelaySeconds` ("if the request ever fails with retry_after larger than what is specified by the option maxDelaySeconds, the request will fail immediately"). It also retries 5xx and network errors.

## 9. Tenant bots: managed bots

- `KeyboardButton.request_managed_bot` (`KeyboardButtonRequestManagedBot`): "pressing the button will ask the user to create and share a bot that will be managed by the current bot. Available for bots that enabled management of other bots in the @BotFather Mini App or using the parameter can_manage_bots of the method setMySettings. Available in private chats only." Fields include `request_id`, `suggested_name`, `suggested_username`.
- Update `managed_bot` (`ManagedBotUpdated`): "information about the creation, token update, or owner update of a bot that is managed by the current bot" — fields `user` (who created it) and `bot`.
- Message field `managed_bot_created` (`ManagedBotCreated`).
- `getManagedBotToken(user_id)` returns the token; `replaceManagedBotToken(user_id)` revokes and returns a new one; `getManagedBotAccessSettings` / `setManagedBotAccessSettings` manage access.
- Bot API 10.5 also added `setMySettings` and changed `getMe` to return `BotFullInfo`.

Check that the installed grammY / `@grammyjs/types` version covers these methods; if not, call them through a thin typed wrapper around `fetch`.

## 10. Payments in Telegram Stars

- "Since your bot sells digital goods and services, all transactions must be carried out in Telegram Stars, with currency tag XTR."
- `sendInvoice` with `currency: "XTR"`; "You can pass an empty string as the provider_token parameter".
- "Your bot must reply using answerPrecheckoutQuery within 10 seconds after receiving this update or the transaction is canceled."
- After `successful_payment`, deliver the service.
- Bots "must be able to respond to the command /paysupport"; refunds via `refundStarPayment`.
- The Update list also has `subscription` (`BotSubscriptionUpdated`): "User payment subscription has changed".

## 11. Mini App data validation

- Server-side: compare `hash` with `hex(HMAC_SHA256(data_check_string, secret_key))`, where `secret_key = HMAC_SHA256(<bot_token>, "WebAppData")` and `data_check_string` is all received fields except `hash`, sorted alphabetically, as `key=<value>`, joined with `\n`.
- "To prevent the use of outdated data, you can additionally check the auth_date field".
- Third-party validation without the token: verify the base64url Ed25519 `signature` over `<bot_id>:WebAppData\n<sorted fields except hash and signature>` with Telegram's public key (production and test keys are listed on the Mini Apps page).

## 12. Conversations plugin

- "Conversations Are Replay Engines": on each new update the function runs again from the start, skipping API calls already made.
- "THE GOLDEN RULE — Code behaving differently between replays must be wrapped in conversation.external."
- Helpers exist for `Math.random()` and `Date.now()` equivalents and for suppressing logs during replay.

## Not covered by these sources

- Post view counts: the Bot API has no method returning channel post views; MTProto is outside this skill.
- Ad marking (`erid`) rules: Russian law, not Telegram docs.
- Watermarking and slideshow generation: ffmpeg/sharp, not Telegram.

## Sources

- https://core.telegram.org/bots/api (Bot API 10.5)
- https://core.telegram.org/bots/faq
- https://core.telegram.org/bots/payments-stars
- https://core.telegram.org/bots/webapps
- https://grammy.dev/advanced/flood
- https://grammy.dev/advanced/scaling
- https://grammy.dev/plugins/conversations
- https://grammy.dev/guide/deployment-types
- https://grammy.dev/plugins/auto-retry
- https://grammy.dev/plugins/transformer-throttler
- https://grammy.dev/guide/api
