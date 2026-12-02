posts-no-permission = You are not allowed to create posts with this bot.
posts-unsupported = This message type can't be posted. Send text, photo, video, document, audio or an album.
posts-draft-menu =
    📝 Draft /post{ $number }
    Channel: { $channel }
posts-channel-none = not selected
posts-btn-choose-channel = Choose channel
posts-btn-publish-now = Publish now
posts-btn-schedule = Schedule
posts-btn-next-slot = Next free slot
posts-btn-edit = Edit
posts-btn-delete = Delete
posts-choose-channel = Where should it go?
posts-edit-prompt = Send the new content for /post{ $number } as your next message.
posts-confirm-delete = Delete draft /post{ $number }?
posts-deleted = Draft deleted.
posts-note-saved = Saved to notes: /note{ $number }
posts-content-updated = /post{ $number } content updated.
posts-issue-empty = The message is empty.
posts-issue-text_too_long = Text is longer than { $limit } characters: { $length }.
posts-issue-caption_too_long = A media caption can have at most { $limit } characters. Now: { $length }.
posts-issue-album_too_large = The album has more than { $limit } items: { $count }.
posts-issue-album_mixed_documents = Documents and audio can only be grouped with the same type.
posts-issue-album_unsupported_media = GIFs and voice messages can't be sent as an album.
posts-issue-album_buttons_dropped = Albums can't have buttons; they will be dropped.
posts-error-not-found = Post not found.
posts-error-forbidden = You can't access this post.
posts-error-content-invalid = The content failed validation.
posts-error-wrong-status = This action isn't available in the post's current status.
posts-confirm-publish-now = Publish /post{ $number } to "{ $channel }" now?
posts-publishing = 🚀 Publishing…
posts-choose-date = Choose a day:
posts-choose-time = Choose a time ({ $timezone }):
posts-day-today = Today
posts-day-tomorrow = Tomorrow
posts-btn-other-datetime = Other date
posts-btn-other-time = Other time
posts-datetime-ask = When should it go out? Examples: 26.11 11:00, tomorrow 9:00, in 2 hours, +30m. Channel time zone: { $timezone }.
posts-datetime-datetime_unrecognized = I couldn't read that date.
posts-datetime-datetime_invalid = That date doesn't exist.
posts-datetime-datetime_in_past = That time has already passed.
posts-scheduled = 🗓 /post{ $number } is scheduled for { $when } in "{ $channel }".
posts-cancelled = /post{ $number } was cancelled.
posts-error-channel-missing = Choose a channel first.
posts-error-in-past = That time has passed.
posts-error-too-far = You can schedule at most one year ahead.
posts-error-in-progress = The post is being published right now.
posts-slots-empty = The channel has no slots. Add them in /slots.
posts-slots-full = No free slots in the next 4 weeks.
posts-slots-limit = At most 100 slots per channel.
posts-slots-title = Slots of "{ $channel }" ({ $timezone }):
posts-slots-ask = Send slots, for example: "mon-fri 09:00 18:00", "daily 12:00", "sat 11:00 ad".
posts-slots-added = Slots added: { $count }.
posts-slot-spec-invalid = I couldn't read those slots.
posts-btn-add-slots = Add slots
posts-slots-menu-label = 🕘 Slots
posts-slot-profile-ad = Ad slots:
posts-published = 🚀 /post{ $number } is published in "{ $channel }".
posts-btn-open = Open
posts-failed = ❌ /post{ $number } was not published in "{ $channel }": { $reason }
posts-unknown = ⚠️ /post{ $number } may not have been published: the connection broke while sending. Check "{ $channel }".
posts-btn-mark-published = ✅ It is published
posts-btn-publish-again = 🔁 Publish again
posts-fail-rights_missing = the bot lacks rights
posts-fail-channel_inactive = the channel is disconnected
posts-fail-channel_not_found = channel not found
posts-fail-content_invalid = the content failed validation
posts-fail-bot_unavailable = the bot is unavailable
posts-fail-bot_forbidden = the bot was removed from the channel
posts-fail-chat_not_found = chat not found
posts-fail-topic_unavailable = the forum topic is unavailable
posts-fail-media_unavailable = the file is unavailable, send it again
posts-fail-bad_request = Telegram rejected the message
posts-fail-rate_limited = Telegram asked to wait
posts-fail-telegram_unavailable = Telegram is unavailable
posts-fail-network_error = connection failure
posts-fail-partial_publish = only part was published
posts-fail-interrupted = publishing was interrupted
posts-menu-new = 📝 New post
posts-menu-schedule = 🗓 Content plan
posts-menu-notes = 🗂 Notes
posts-newpost-prompt = Send or forward a post here: text, photo, video, document or album.
posts-newdraft-prompt = I'll save your next message to notes.
posts-plan-title = Content plan for "{ $channel }", next 14 days:
posts-plan-empty = Nothing is scheduled for the next 14 days.
posts-page = { $page }/{ $pages }
posts-snippet-media = [media]
posts-card =
    /post{ $number } · { $status }
    Channel: { $channel }
    When: { $when }
    Editor: { $editor }
    Kind: { $kind }
    Note: /note{ $note }{ $options }{ $error }
posts-status-draft = draft
posts-status-scheduled = scheduled
posts-status-publishing = publishing
posts-status-published = published
posts-status-failed = failed
posts-status-cancelled = cancelled
posts-status-deleted = deleted
posts-status-unknown = status unknown
posts-kind-regular = regular
posts-kind-ad = 💰 ad
posts-btn-reschedule = Reschedule
posts-btn-cancel = Cancel publication
posts-confirm-cancel = Cancel /post{ $number }?
posts-edit-media-unsupported = Only the text and caption of a published post can be changed.
posts-message-missing = The message was not found in the channel.
posts-edit-failed = Couldn't edit the post: { $reason }
notes-title = Notes:
notes-empty = No notes yet.
notes-kind-all = All
notes-kind-draft = Drafts
notes-kind-template = Templates
notes-kind-creative = Creatives
notes-kind-imported = Imported
notes-card =
    /note{ $number } · { $kind }
    { $title }
    Source: { $source }
    Created: { $created }
    Posts: { $used }
notes-btn-use = Make a post
notes-btn-rename = Rename
notes-btn-delete = Delete
notes-rename-ask = Send a new title (up to 100 characters) or "-" to clear it.
notes-confirm-delete = Delete /note{ $number }?
notes-deleted = Note deleted.
notes-in-use = The note is used by a scheduled post.
notes-source-telegram = Telegram
notes-source-notion = Notion
notes-source-ai = AI
notes-source-import = import
