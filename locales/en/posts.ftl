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
posts-issue-link_preview_needs_single_photo = This format works only with one photo.
posts-issue-preview_image_missing = The link-preview image is missing. Prepare it again.
posts-error-not-found = Post not found.
posts-error-forbidden = You can't access this post.
posts-error-content-invalid = The content failed validation.
posts-error-wrong-status = This action isn't available in the post's current status.
posts-error-media-changed = The post media changed; try the action again.
posts-confirm-publish-now = Publish /post{ $number } to "{ $channel }" now?
posts-publishing = 🚀 Publishing…
posts-picker-day-empty = { $channel } · { $date } · no posts scheduled
posts-picker-day-busy =
    { $count ->
        [one] { $channel } · { $date } · { $count } post: { $times }
       *[other] { $channel } · { $date } · { $count } posts: { $times }
    }
posts-picker-hint = Choose a day and time ({ $timezone })
posts-picker-chosen = Selected: { $when } ({ $relative })
posts-picker-show-calendar = 🗓 Show calendar
posts-picker-hide-calendar = 🗓 Hide calendar
posts-picker-choose-hour = ——— Choose hour ———
posts-picker-choose-hour-btn = Choose hour ↘
posts-picker-choose-minutes = Choose minutes ↘
posts-picker-hours-collapsed = Hours: { $hour } ↘
posts-picker-minutes-collapsed = Minutes: { $minute } ↘
posts-picker-minutes-divider = ——— Minutes: { $minute } ———
posts-picker-manual = ⌨️ Enter manually
posts-picker-apply = Apply time
posts-picker-confirm =
    Schedule to "{ $channel }"
    { $relative } ({ $when })?
posts-picker-confirm-settings = Post settings:
posts-picker-make-changes = Make changes
posts-picker-confirm-yes = Yes, schedule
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

## Post lifecycle: settings, pin, unpin, delete, reminders
posts-btn-settings = Settings
posts-settings-title = ⚙️ Settings of post /post{ $postNo }
posts-settings-back = ← Back
posts-settings-saved = Settings of post /post{ $postNo } saved.
posts-duration-hours = { $value } h
posts-duration-days = { $value } d
posts-duration-minutes = { $value } min
posts-duration-delete-48h = 48 h (47:50)
posts-duration-prompt = Send a duration, e.g. 36, 36h, 90m or 3d.
posts-duration-invalid = I could not read that. Example: 36h or 2d.
posts-duration-cancelled = Input cancelled.
posts-lifecycle-issue-lifecycle-minutes-out-of-range = The duration must be between { $min } and { $max } minutes.
posts-lifecycle-issue-unpin-requires-pin = Turn pinning on first.
posts-lifecycle-warning-delete-after-48h-reminder = Bots can delete a post only within 48 hours. Later we will remind you to delete it manually.
posts-lifecycle-warning-unpin-after-delete-skipped = The post is deleted before the unpin time, so no unpin is needed.
posts-lifecycle-delete-reminder = 🗑 It is time to delete post /post{ $postNo } from "{ $channel }".
posts-lifecycle-open-post = Open post
posts-lifecycle-deleted-manually = ✅ Deleted manually
posts-lifecycle-remind-tomorrow = ⏰ Remind me tomorrow
posts-lifecycle-marked-deleted = Post /post{ $postNo } is marked as deleted.
posts-lifecycle-remind-scheduled = I will remind you in 24 hours.
posts-lifecycle-deleted = 🗑 Post /post{ $postNo } was deleted from "{ $channel }".
posts-lifecycle-rights-missing = Failed: the bot lacks rights in "{ $channel }" ({ $rights }).
posts-lifecycle-failed = Could not run "{ $step }" for /post{ $postNo }.
posts-lifecycle-step-pin = pin
posts-lifecycle-step-unpin = unpin
posts-lifecycle-step-delete = delete
posts-lifecycle-step-delete-reminder = delete reminder

## Recurring posts
posts-repeat-button = 🔁 Repeat
posts-repeat-daily = Every day at { $time }
posts-repeat-every-hours = Every { $hours } h
posts-repeat-every-days = Every { $days } days at { $time }
posts-repeat-weekdays = On { $days } at { $time }
posts-repeat-pick-days = Choose weekdays
posts-repeat-save = Save
posts-repeat-limit = Set a limit…
posts-repeat-off = Turn repeat off
posts-repeat-next = Next runs: { $dates }
posts-repeat-summary = 🔁 { $rule }
posts-repeat-until = until { $date }
posts-repeat-count = { $count } times
posts-repeat-child-of = Repeat of post /post{ $parentNo }
posts-repeat-hours-prompt = Repeat every how many hours? A number from 1 to 168.
posts-repeat-limit-prompt = Send an end date (31.12) or a number of runs (10 times).
posts-repeat-issue-repeat-invalid-interval = The interval is out of range.
posts-repeat-issue-repeat-invalid-time = Use HH:MM time.
posts-repeat-issue-repeat-invalid-until = The end date is in the past.
posts-repeat-issue-repeat-invalid-count = Runs must be between 1 and 365.
posts-repeat-not-for-child = Set repeat on the original post.
posts-weekday-short =
    { $day ->
        [0] Mon
        [1] Tue
        [2] Wed
        [3] Thu
        [4] Fri
        [5] Sat
       *[6] Sun
    }

## Send options, forum topics, batch editing
posts-options-silent-on = 🔕 Silent: on
posts-options-silent-off = 🔔 Silent: off
posts-options-protect-on = 🔒 Protected: on
posts-options-protect-off = 🔓 Protected: off
posts-options-published-locked = The post is already published; this setting applies only to new publications.
posts-options-topic = 🧵 Topic: { $topic }
posts-options-topic-general = General
posts-topic-not-found = The topic of /post{ $postNo } was deleted. Choose another topic.
posts-batch-button = ☑️ Select several
posts-batch-selected = Selected: { $count } of { $limit }
posts-batch-limit = You can select at most { $limit } posts.
posts-batch-shift = Shift by { $delta }
posts-batch-shift-custom = Shift…
posts-batch-shift-prompt = Shift by how much? E.g. +2h, -1d, 30m.
posts-batch-pin-on = 📌 Pin
posts-batch-pin-off = Do not pin
posts-batch-delete-after = 🗑 Delete after { $duration }
posts-batch-delete-off = Do not delete
posts-batch-silent-on = 🔕 Silent
posts-batch-silent-off = 🔔 With sound
posts-batch-cancel = ✖️ Cancel selected
posts-batch-cancel-confirm = Cancel { $count } posts?
posts-batch-clear = Clear selection
posts-batch-done = Done
posts-batch-result = Changed: { $changed }. Skipped: { $skipped }.
posts-batch-skip-not-scheduled = /post{ $postNo }: not scheduled
posts-batch-skip-forbidden = /post{ $postNo }: no permission
posts-batch-skip-in-past = /post{ $postNo }: time is in the past
posts-batch-skip-invalid-options = /post{ $postNo }: invalid settings
posts-batch-skip-not-found = /post{ $postNo }: not found
posts-batch-skip-failed = /post{ $postNo }: error, try again

## Templates in posts (Task 31)
posts-options-template-on = 🎨 Template: on
posts-options-template-off = 🎨 Template: off
posts-render-warning-album-buttons-dropped = Buttons cannot be attached to an album — the post goes out without them.
posts-render-failed = Could not build post /post{ $postNo } with the template.
posts-fail-render_failed = the post does not fit the template
posts-render-warning-rich-media-dropped = Rich messages cannot carry this media; it will be removed.
posts-render-warning-rich-buttons-dropped = Rich messages cannot carry buttons; they will be dropped.

posts-publish-gate-timeout = ⚠️ Post /post{ $postNo } was not published: media preparation did not finish within 10 minutes
posts-publish-content-invalid = ⚠️ Post /post{ $postNo } was not published: after formatting the text exceeds Telegram's limit

posts-pin-none = Don't pin
posts-pin-forever = Pin forever
posts-pin-forever-value = Pinned forever
posts-pin-for-value = Pin for { $duration }
posts-pin-preset = for { $duration }
posts-pin-screen = 📌 Pin post

    If you choose a duration, the bot will pin the post on publish and unpin it automatically.
posts-delete-none = Don't delete
posts-delete-after-value = Delete after { $duration }
posts-delete-after-reminder-value = Delete after { $duration } (reminder)
posts-delete-screen = ⏳ Auto-delete post

    Choose how long after publishing to delete the post.

    By Telegram rules, a bot can only delete a message within 48 hours. For longer durations, the bot will send a reminder with a link to delete it manually.
