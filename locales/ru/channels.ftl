channels-add-channel-prompt = Нажмите кнопку ниже и выберите канал. Telegram попросит выдать боту права администратора.
channels-add-group-prompt = Нажмите кнопку ниже и выберите группу или форум.
channels-btn-pick-channel = Выбрать канал
channels-btn-pick-group = Выбрать группу
channels-connected = ✅ «{ $title }» подключён.
channels-keyboard-done = Готово.
channels-pending-approval = Бота добавили в «{ $title }» (пользователь { $userId }). Подключить этот чат?
channels-pending-for-adder = Владелец бота должен подтвердить подключение «{ $title }».
channels-btn-approve = ✅ Подключить
channels-btn-open-card = Открыть настройки
channels-activated = «{ $title }» подключён.
channels-removed = ⛔ Бота убрали из «{ $title }». Публикации туда остановлены.
channels-error-kind = Этот тип чата не поддерживается.
channels-error-not-found = Канал не найден.
channels-error-inactive = «{ $title }» отключён.
channels-error-rights-missing = У бота нет прав в «{ $title }»: { $missing }.
channels-action-publish = публикация
channels-action-edit = редактирование
channels-action-delete = удаление
channels-action-pin = закрепление
channels-action-invite = приём заявок
channels-action-welcome = приветствия
channels-error-forbidden = Нет права: { $permission }.
channels-invite-invalid = Ссылка недействительна или уже использована.
team-title = Команда «{ $title }»
team-choose-channel = Выберите канал, чтобы управлять командой.
team-all-channels = 🌐 Все каналы
team-role-owner = владелец
team-role-admin = администратор
team-role-editor = редактор
team-role-author = автор
team-btn-invite = ➕ Пригласить
team-btn-remove = Удалить из команды
team-confirm-remove = Удалить { $name } из команды?
team-choose-role = Какую роль дать новому участнику?
team-invite-created = Ссылка для приглашения ({ $role }), действует до { $expires }, одноразовая: { $link }
team-joined = Вы в команде: { $channels }. Роль: { $role }.
team-joined-notify = { $name } принял приглашение ({ $role }).
team-already-owner = Вы уже владелец этого бота.
team-self-change = Нельзя менять свою роль.
team-member-forbidden = Недостаточно прав, чтобы менять этого участника.
team-perm-create = создавать посты
team-perm-schedule = планировать
team-perm-publish_now = публиковать сразу
team-perm-edit_any = править чужие посты
team-perm-delete = удалять
team-perm-manage_templates = шаблоны
team-perm-manage_channel = настройки канала
team-perm-view_stats = статистика
team-perm-manage_ads = реклама
team-perm-manage_team = команда
team-perm-broadcast = рассылки
channels-menu-label = 📢 Каналы
team-menu-label = 👥 Команда
channels-list-title = Ваши каналы и группы:
channels-list-empty = Пока нет каналов. Добавьте бота администратором или нажмите «➕ Канал».
channels-btn-add-channel = ➕ Канал
channels-btn-add-group = ➕ Группа
channels-kind-channel = канал
channels-kind-group = группа
channels-kind-supergroup = супергруппа
channels-kind-forum = форум
channels-card =
    { $icon } <b>{ $title }</b>
    { $kind } · { $username }

    🕒 Часовой пояс: { $timezone }
    💬 Обсуждение: { $discussion }
    👥 Команда: { $members ->
        [0] пока никого
        [one] { $members } участник
        [few] { $members } участника
       *[other] { $members } участников
    }

    <b>Права бота</b> · проверены { $checkedAt }
channels-card-rights-core = <i>Для постов:</i>
channels-card-rights-optional = <i>По желанию — для заявок на вступление и приветствий:</i>
channels-card-right-missing = { $action } — не выдано
channels-private = приватный
channels-no-discussion = нет
channels-btn-refresh = 🔄 Проверить права
channels-btn-timezone = 🕒 Часовой пояс
channels-btn-team = 👥 Команда
channels-btn-disconnect = 🔌 Отключить
channels-btn-reconnect = 🔌 Подключить снова
channels-btn-back = « Назад
channels-btn-manual-tz = ✏️ Ввести вручную
channels-timezone-ask = Пришлите часовой пояс в формате IANA, например Europe/Moscow.
channels-timezone-saved = Часовой пояс сохранён. Уже запланированные посты не сдвигаются.
channels-timezone-invalid = Не знаю такой часовой пояс.
channels-confirm-disconnect = Отключить «{ $title }»? Бот останется в чате, но публикации туда прекратятся.
channels-rights-lost = ⚠️ В «{ $title }» у бота пропали права: { $actions }.

## Forum topics
channels-topic-unnamed = Тема #{ $threadId }
channels-topics-hint = Темы появляются в списке, когда в них кто-то пишет или их создают.
channels-topics-empty = Тем пока нет — пост уйдёт в «Общую».
