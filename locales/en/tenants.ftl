tenants-error-token-format = This doesn't look like a token. A token looks like 123456789:AAE… and comes from @BotFather.
tenants-error-token-rejected = Telegram rejected this token. Check that you copied all of it, or issue a new one in @BotFather.
tenants-error-bot-already-connected = The bot @{ $username } is already connected to the service.
tenants-error-token-mismatch = This token belongs to another bot. Send a new token for @{ $username }.
tenants-error-bot-not-managed = This bot is connected by token. Send a new token from @BotFather.
tenants-error-bot-not-found = Bot not found.
tenants-error-webhook-failed = Couldn't set up updates for the bot. Try again in a minute.
tenants-updatebot-primary = The primary bot token is set in the BOT_TOKEN variable on the server.
tenants-error-primary-unavailable = The service's primary bot is unavailable. Try again later.

tenants-cmd-start = Main menu
tenants-cmd-bot = Bot settings
tenants-cmd-newpost = New post
tenants-cmd-schedule = Content plan
tenants-cmd-notes = Notes
tenants-cmd-channels = Channels
tenants-cmd-addchannel = Connect a channel
tenants-cmd-addgroup = Connect a group
tenants-cmd-team = Team
tenants-cmd-settings = Settings
tenants-cmd-statistic = Statistics
tenants-cmd-advertisers = Advertisers
tenants-cmd-broadcast = Broadcast
tenants-cmd-updatebot = Update the bot token
tenants-cmd-lang = Language / Язык
tenants-cmd-help = Help
tenants-cmd-cancel = Cancel current input
tenants-cmd-admin = Admin

tenants-onboarding-guide =
    👋 Hi! I help run Telegram channels: I schedule, publish, pin and delete posts on time. It's free.

    Everything works through your own bot. The fastest way is the "🤖 Create bot" button below: Telegram creates a bot and hands it to me right away.

    You can also create a bot manually:
    1. Open @BotFather and send /newbot.
    2. Choose a name, for example "My posting".
    3. Choose a username ending in bot, for example my_posting_bot.
    4. BotFather sends a token like 123456789:AAE…
    5. Tap "🔑 Paste token" and send the token here. I delete the message with the token right away.
tenants-onboarding-paste-hint = Already have a token from @BotFather?
tenants-btn-create-bot = 🤖 Create bot
tenants-btn-paste-token = 🔑 Paste token
tenants-btn-open-bot = Open @{ $username }
tenants-btn-source-code = Source code and setup
tenants-managed-suggested-name = My posting
tenants-token-ask = Send the bot token in one message.
tenants-token-connected = ✅ The bot @{ $username } is connected. Open it and press "Start"; everything else happens there.
tenants-managed-connected = ✅ The bot @{ $username } is created and connected. Open it and press "Start".
tenants-token-delete-failed = I couldn't delete the message with the token. Delete it yourself so the token doesn't stay in the chat.
tenants-token-not-accepted = This is a private instance; other bots can't be connected here. I deleted the message with the token.
tenants-your-bots = Your bots in the service:
tenants-private-instance = This is a private posting bot. You can install the same service for yourself for free.
tenants-owner-claimed = You are now the owner of this instance. Other users will see the private-bot message.
tenants-managed-owner-changed = The owner of @{ $username } changed, so I disconnected the bot. Create a new bot via /start.
tenants-error-managed-token = Couldn't get the token of the created bot. Try creating the bot again.

tenants-menu-title = Main menu of @{ $username }. Choose a section:
tenants-menu-bot = 🤖 Bot
tenants-menu-lang = 🌐 Language
tenants-bot-private = This is a private bot. Only its owners and channel editors can use it.
tenants-btn-get-own-bot = Get your own bot
tenants-onboarding-hint = To connect your own bot, send /start.
tenants-access-denied-short = No access.
tenants-bot-card =
    🤖 Bot @{ $username }
    Type: { $kind ->
        [primary] primary service bot
        [managed] created via the service
       *[token] connected by token
    }
    Status: { $status ->
        [active] working
        [error] has errors
        [revoked] token revoked
       *[disabled] disabled
    }
    Token updated: { $tokenUpdatedAt }
    Updates: { $mode ->
        [webhook] webhook
       *[polling] polling
    }
    Last error: { $lastError }
tenants-btn-update-token = 🔄 Update token
tenants-btn-rotate-managed = 🔄 Issue a new token
tenants-rotate-managed-confirm = Issue a new token for @{ $username }? The old one stops working.
tenants-updatebot-ask = Send this bot's new token from @BotFather (/token or /revoke). I delete the message with the token right away.
tenants-token-rotated = ✅ Token updated; the bot is working.
tenants-token-use-updatebot = That looks like a bot token. I deleted the message. To change the token, use /updatebot.
tenants-lang-choose = Choose a language:
tenants-lang-set = Done, the language is English.
tenants-lang-button-ru = 🇷🇺 Русский
tenants-lang-button-en = 🇬🇧 English
tenants-lang-auto = Automatic (Telegram language)

tenants-help-text =
    ℹ️ How to use the bot

    Send the bot text, a photo, a video or an album: it saves a draft and offers a channel and time.

    /newpost — new post
    /schedule — content plan
    /notes — notes and templates
    /channels — channels and groups
    /addchannel — connect a channel
    /addgroup — connect a group or forum
    /team — team
    /settings — settings
    /statistic — statistics
    /advertisers — advertisers
    /broadcast — broadcast to subscribers
    /updatebot — update the bot token
    /lang — language
    /help — help
    /cancel — cancel current input
tenants-help-admin-line = /admin — admin panel
tenants-help-menu-button = ℹ️ Help
tenants-help-button-support = 💬 Support
tenants-help-button-updates = 📢 Service news
tenants-help-button-source = ⭐ Source code

tenants-notify-bot-revoked = ⚠️ The token of @{ $username } no longer works, so the bot is stopped. Send a new token from @BotFather here: tap /start → "🔑 Paste token".
tenants-notify-managed-refreshed = The token of @{ $username } was revoked; I issued a new one. The bot keeps working.
tenants-notify-bot-error = ⚠️ For more than a day Telegram can't deliver updates to @{ $username }. Error: { $error }
tenants-notify-webhook-url-changed = ⚠️ @{ $username } was connected to another service and stopped receiving commands. One token can't serve two services. Issue a new token in @BotFather and send it here via /start → "🔑 Paste token".
