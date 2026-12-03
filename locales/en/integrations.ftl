integrations-menu-ai = ✨ AI post
integrations-ai-shorten = ✂️ Shorten with AI
integrations-ai-shorten-length = Shorten to how many characters?
integrations-ai-headlines = 💡 Headlines
integrations-ai-headlines-result = Pick a headline — it becomes the first line:
integrations-ai-working = ⏳ AI is working on the text…
integrations-ai-proposal = AI version ({ $length } characters). Requests left today: { $remaining }.
integrations-ai-accept = ✅ Apply
integrations-ai-retry = 🔁 Another version
integrations-ai-discard = ✖️ Keep the original
integrations-ai-applied = Post /post{ $number } text updated.
integrations-ai-choose-channel = Which channel is the post for?
integrations-ai-brief-prompt = Describe the post: topic, main idea, call to action.
integrations-ai-brief-too-long = The brief is longer than 2000 characters. Shorten it.
integrations-ai-disabled = The AI assistant is not configured on this server.
integrations-ai-quota-exceeded = The daily limit of { $limit } AI requests is used up.
integrations-ai-error-rate-limited = The AI is busy. Try again in a minute.
integrations-ai-error-timeout = The AI did not answer within 30 seconds.
integrations-ai-error-failed = The AI returned an empty answer. Try again.
integrations-ai-too-long = The AI could not fit into { $limit } characters.
integrations-ai-post-not-editable = This post is already published; AI editing is unavailable.
integrations-gcal-card-button = 📅 Google Calendar
integrations-gcal-event-title = POST
integrations-gcal-instructions = The bot will add a “POST” event to your Google Calendar at the time of every publication of this channel. Neither the post text nor the client gets into the calendar.

  1. Create a calendar in Google Calendar.
  2. “Settings and sharing” → “Share with specific people” → add { $email } with “Make changes to events”.
  3. To let clients see it, turn on “Make available to public” there.
  4. Send the calendar ID (“Integrate calendar” → “Calendar ID”) or its link here.
integrations-gcal-connect = 🔗 Connect
integrations-gcal-other = 🔁 Another calendar
integrations-gcal-sync-now = 🔄 Sync now
integrations-gcal-disconnect = 🚫 Disconnect
integrations-gcal-disconnect-confirm = Disconnect “{ $title }”? Events already created stay there.
integrations-gcal-connected = ✅ Calendar “{ $title }” connected. Events appear within a minute.
integrations-gcal-status = Calendar: “{ $title }”. Updated: { $time }.
integrations-gcal-status-error = ⚠️ No access to “{ $title }”. Check that { $email } can make changes to events.
integrations-gcal-disabled = Google Calendar sync is not configured on this server.
integrations-gcal-bad-id = That does not look like a Google Calendar ID or link.
integrations-gcal-no-access = No access to the calendar. Add { $email } with “Make changes to events”.
integrations-gcal-sync-failed = ⚠️ Could not update Google Calendar “{ $title }”: no access.

integrations-sheets-detail-busy = Busy only
integrations-sheets-detail-type = Post type
integrations-sheets-detail-title = Titles
integrations-sheets-type-busy = Publication
integrations-sheets-type-regular = Post
integrations-sheets-type-ad = Advertising

# Google Sheets content plan
integrations-menu-sheets = 📊 Google Sheets
integrations-sheets-disabled = Google Sheets sync is not configured on this server.
integrations-sheets-instructions = Share the spreadsheet with service account { $email } as an editor (Share → paste the email), then send the spreadsheet link or its ID. /cancel cancels.
integrations-sheets-bad-link = That does not look like a Google Sheets link or ID. Try again. /cancel cancels.
integrations-sheets-no-access = Service account { $email } has no access to the spreadsheet. Share it with editor rights.
integrations-sheets-not-found = Spreadsheet not found. Check the link.
integrations-sheets-connected = Spreadsheet “{ $title }” connected. Syncing the schedule…
integrations-sheets-sync-now = 🔄 Sync now
integrations-sheets-delete = 🗑 Disconnect
integrations-sheets-delete-confirm = Disconnect “{ $title }”? Its data stays.
integrations-sheets-detail = How detailed should the plan be?
integrations-sheets-detail-change = Detail changed to “{ $detail }”. Syncing…
integrations-sheets-sync-failed = ⚠️ Could not update “{ $title }”: no access.
integrations-sheets-scope = Which channels should the plan cover?
integrations-sheets-scope-all = All channels
integrations-sheets-tab = Content plan
integrations-sheets-header = Date|Time|Channel|Type|Status|Title
integrations-sheets-status-scheduled = Scheduled
integrations-sheets-status-publishing = Publishing
integrations-sheets-status-published = Published

# Import into notes
integrations-menu-import = 📥 Import
integrations-import-notion = Notion
integrations-import-archive = Telegram archive
integrations-archive-instructions = Telegram Desktop → chat with the old bot → “⋮” → “Export chat history” → JSON format, no media. Send the result.json file here (up to 20 MB).
integrations-archive-scanning = ⏳ Reading the archive…
integrations-archive-empty = The archive has no text messages.
integrations-archive-too-big = The file is larger than 20 MB. Export without media or in parts.
integrations-archive-not-json = Send the result.json file from the export.
integrations-archive-invalid = This does not look like a Telegram JSON export.
integrations-archive-expired = The request expired; send the file again.
integrations-archive-choose-sender = Whose messages to import? Usually the old bot.
integrations-archive-progress = ⏳ Processed { $done } of { $total }…
integrations-archive-done = ✅ Import finished: { $imported } notes (/note{ $first } – /note{ $last }), { $duplicates } duplicates, { $empty } without text, { $service } service, { $missingMedia } without media, { $issues } need fixes.
integrations-archive-no-media-prefix = [no media]{ " " }
integrations-notion-instructions = 1. Open notion.so/my-integrations → “New integration” (Internal).
  2. Copy the “Internal Integration Secret” and send it here — I will delete the message at once.
  3. On the Notion page: “…” → “Connections” → add the integration.
integrations-notion-token-saved = The Notion token is saved encrypted.
integrations-notion-token-invalid = Notion rejected the token. Check it and send again.
integrations-notion-token-not-deleted = ⚠️ Could not delete the message with the token — delete it manually.
integrations-notion-token-missing = Connect Notion first.
integrations-notion-page-prompt = Send the Notion page link.
integrations-notion-bad-link = No page id found in the link.
integrations-notion-not-found = The page was not found or is not connected to the integration.
integrations-notion-working = ⏳ Importing the page…
integrations-notion-done = ✅ Created note /note{ $number }: { $length } characters, { $images } images.
integrations-import-skipped = Skipped blocks: { $skipped }.
integrations-import-issues = Fix before publishing: { $issues }.
integrations-notion-replace-token = 🔑 Replace token
integrations-notion-delete-token = 🗑 Delete token
