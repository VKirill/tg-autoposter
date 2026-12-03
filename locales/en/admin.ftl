admin-menu-button = 🛠 Admin
admin-not-allowed = This command is for instance administrators only.
admin-home-title = 🛠 Admin panel
admin-button-stats = 📊 Stats
admin-button-bots = 🤖 Bots
admin-button-announce = 📣 Announcement
admin-button-back = ← Back
admin-button-prev = ← Previous
admin-button-next = Next →
admin-stats =
    📊 Instance stats
    Tenants: { $tenantsActive } active, { $tenantsDisabled } disabled
    Bots: { $botsActive } active (errors { $botsError }, revoked { $botsRevoked }, disabled { $botsDisabled })
    Channels: { $channelsActive }
    Posts: { $postsScheduled } scheduled, { $postsPublishedToday } published today
    Failed jobs in 24 h: { $failedJobs }
    Queues (waiting / active / delayed / failed):
    { $queueLines }
admin-bots-title = 🤖 Bots: { $total }. Page { $page } of { $pages }
admin-bot-card =
    @{ $username }
    Type: { $kind }
    Status: { $status }
    Tenant: { $tenantStatus }
    Owner: { $ownerId }
    Last error: { $lastError }
    Connected: { $createdAt }
admin-bot-kind-primary = primary
admin-bot-kind-managed = managed
admin-bot-kind-token = token
admin-status-active = active
admin-status-disabled = disabled
admin-status-revoked = token revoked
admin-status-error = error
admin-button-disable-bot = ⛔ Disable bot
admin-button-enable-bot = ✅ Enable bot
admin-button-disable-tenant = ⛔ Disable tenant
admin-button-enable-tenant = ✅ Enable tenant
admin-confirm-disable-bot = Disable @{ $username }? The bot stops answering and scheduled posts will not go out.
admin-confirm-disable-tenant = Disable the tenant and its bots ({ $bots })?
admin-button-confirm = Yes, disable
admin-button-cancel = Cancel
admin-bot-disabled = Bot @{ $username } disabled.
admin-bot-enabled = Bot @{ $username } enabled.
admin-tenant-disabled = Tenant disabled, bots: { $bots }.
admin-tenant-enabled = Tenant enabled.
admin-cannot-disable-primary = The primary bot and its tenant cannot be disabled.
admin-action-failed = The action failed. See the logs.
admin-notice-bot-disabled = The service administrator disabled your bot @{ $username }. Scheduled posts will not be published.
admin-notice-bot-enabled = Bot @{ $username } works again. Reschedule posts whose time has passed.
admin-notice-tenant-disabled = The service administrator disabled your account and bots.
admin-notice-tenant-enabled = Your account is active again.
admin-button-support = 💬 Support
admin-ann-prompt = Send one message for the announcement: text, a photo or a video with a caption.
admin-ann-album-unsupported = Albums are not accepted: send one message.
admin-ann-preview = Bot owners who will get this: { $total }. Send?
admin-button-ann-send = 📣 Send
admin-ann-progress = Sending: { $done } of { $total }. Delivered { $sent }, blocked { $blocked }, errors { $failed }.
admin-ann-done = ✅ Announcement sent. Delivered { $sent }, blocked { $blocked }, errors { $failed }.
admin-ann-cancelled = Sending stopped. Delivered { $sent } of { $total }.
admin-ann-expired = The wait timed out. Start again.
admin-ann-no-recipients = There are no recipients.
