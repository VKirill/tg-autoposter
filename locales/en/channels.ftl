channels-add-channel-prompt = Tap the button below and pick a channel. Telegram will ask you to make the bot an administrator.
channels-add-group-prompt = Tap the button below and pick a group or forum.
channels-btn-pick-channel = Pick a channel
channels-btn-pick-group = Pick a group
channels-connected = ✅ "{ $title }" is connected.
channels-keyboard-done = Done.
channels-pending-approval = The bot was added to "{ $title }" by user { $userId }. Connect this chat?
channels-pending-for-adder = The bot owner has to approve "{ $title }".
channels-btn-approve = ✅ Connect
channels-btn-open-card = Open settings
channels-activated = "{ $title }" is connected.
channels-removed = ⛔ The bot was removed from "{ $title }". Posting there is stopped.
channels-error-kind = This chat type is not supported.
channels-error-not-found = Channel not found.
channels-error-inactive = "{ $title }" is disconnected.
channels-error-rights-missing = The bot lacks rights in "{ $title }": { $missing }.
channels-action-publish = posting
channels-action-edit = editing
channels-action-delete = deleting
channels-action-pin = pinning
channels-action-invite = join requests
channels-action-welcome = welcomes
channels-error-forbidden = Missing permission: { $permission }.
channels-invite-invalid = This link is invalid or already used.
team-title = Team of "{ $title }"
team-choose-channel = Pick a channel to manage its team.
team-all-channels = 🌐 All channels
team-role-owner = owner
team-role-admin = admin
team-role-editor = editor
team-role-author = author
team-btn-invite = ➕ Invite
team-btn-remove = Remove from team
team-confirm-remove = Remove { $name } from the team?
team-choose-role = Which role should the new member get?
team-invite-created = Invite link ({ $role }), valid until { $expires }, single use: { $link }
team-joined = You joined the team: { $channels }. Role: { $role }.
team-joined-notify = { $name } accepted the invite ({ $role }).
team-already-owner = You already own this bot.
team-self-change = You can't change your own role.
team-member-forbidden = You can't change this member.
team-perm-create = create posts
team-perm-schedule = schedule
team-perm-publish_now = publish now
team-perm-edit_any = edit others' posts
team-perm-delete = delete
team-perm-manage_templates = templates
team-perm-manage_channel = channel settings
team-perm-view_stats = statistics
team-perm-manage_ads = ads
team-perm-manage_team = team
team-perm-broadcast = broadcasts
channels-menu-label = 📢 Channels
team-menu-label = 👥 Team
channels-list-title = Your channels and groups:
channels-list-empty = No channels yet. Make the bot an admin or tap "➕ Channel".
channels-btn-add-channel = ➕ Channel
channels-btn-add-group = ➕ Group
channels-kind-channel = channel
channels-kind-group = group
channels-kind-supergroup = supergroup
channels-kind-forum = forum
channels-card =
    { $icon } <b>{ $title }</b>
    { $kind } · { $username }

    🕒 Time zone: { $timezone }
    💬 Discussion: { $discussion }
    👥 Team: { $members ->
        [0] nobody yet
        [one] { $members } member
       *[other] { $members } members
    }

    <b>Bot rights</b> · checked { $checkedAt }
channels-card-rights-core = <i>For posts:</i>
channels-card-rights-optional = <i>Optional — for join requests and welcome messages:</i>
channels-card-right-missing = { $action } — not granted
channels-private = private
channels-no-discussion = none
channels-btn-refresh = 🔄 Check rights
channels-btn-timezone = 🕒 Time zone
channels-btn-team = 👥 Team
channels-btn-disconnect = 🔌 Disconnect
channels-btn-reconnect = 🔌 Reconnect
channels-btn-back = « Back
channels-btn-manual-tz = ✏️ Enter manually
channels-timezone-ask = Send an IANA time zone, for example Europe/Moscow.
channels-timezone-saved = Time zone saved. Already scheduled posts keep their time.
channels-timezone-invalid = Unknown time zone.
channels-confirm-disconnect = Disconnect "{ $title }"? The bot stays in the chat but stops posting there.
channels-rights-lost = ⚠️ The bot lost rights in "{ $title }": { $actions }.

## Forum topics
channels-topic-unnamed = Topic #{ $threadId }
channels-topics-hint = Topics appear here after someone creates or writes in them.
channels-topics-empty = No topics yet — the post goes to General.
