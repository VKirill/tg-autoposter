admin-menu-button = 🛠 Админка
admin-not-allowed = Эта команда доступна только администраторам сервиса.
admin-home-title = 🛠 Панель администратора
admin-button-stats = 📊 Статистика
admin-button-bots = 🤖 Боты
admin-button-announce = 📣 Объявление
admin-button-back = ← Назад
admin-button-prev = ← Раньше
admin-button-next = Позже →
admin-stats =
    📊 Статистика сервиса
    Тенанты: { $tenantsActive } активных, { $tenantsDisabled } отключено
    Боты: { $botsActive } активных (ошибки { $botsError }, отозваны { $botsRevoked }, отключены { $botsDisabled })
    Каналы: { $channelsActive }
    Посты: запланировано { $postsScheduled }, опубликовано сегодня { $postsPublishedToday }
    Упавшие задачи за 24 ч: { $failedJobs }
    Очереди (ждут / в работе / отложены / упали):
    { $queueLines }
admin-bots-title = 🤖 Боты: { $total }. Страница { $page } из { $pages }
admin-bot-card =
    @{ $username }
    Тип: { $kind }
    Статус: { $status }
    Тенант: { $tenantStatus }
    Владелец: { $ownerId }
    Последняя ошибка: { $lastError }
    Подключён: { $createdAt }
admin-bot-kind-primary = основной
admin-bot-kind-managed = управляемый
admin-bot-kind-token = по токену
admin-status-active = работает
admin-status-disabled = отключён
admin-status-revoked = токен отозван
admin-status-error = ошибка
admin-button-disable-bot = ⛔ Отключить бота
admin-button-enable-bot = ✅ Включить бота
admin-button-disable-tenant = ⛔ Отключить тенанта
admin-button-enable-tenant = ✅ Включить тенанта
admin-confirm-disable-bot = Отключить @{ $username }? Бот перестанет отвечать, запланированные посты не выйдут.
admin-confirm-disable-tenant = Отключить тенанта и его ботов ({ $bots })?
admin-button-confirm = Да, отключить
admin-button-cancel = Отмена
admin-bot-disabled = Бот @{ $username } отключён.
admin-bot-enabled = Бот @{ $username } включён.
admin-tenant-disabled = Тенант отключён, ботов: { $bots }.
admin-tenant-enabled = Тенант включён.
admin-cannot-disable-primary = Основного бота сервиса и его тенанта отключить нельзя.
admin-action-failed = Не удалось выполнить действие. Подробности в логах.
admin-notice-bot-disabled = Администратор сервиса отключил вашего бота @{ $username }. Запланированные посты не будут опубликованы.
admin-notice-bot-enabled = Бот @{ $username } снова работает. Посты, время которых прошло, перенесите в контент-плане.
admin-notice-tenant-disabled = Администратор сервиса отключил ваш аккаунт и ботов.
admin-notice-tenant-enabled = Ваш аккаунт снова активен.
admin-button-support = 💬 Поддержка
admin-ann-prompt = Отправьте одно сообщение для объявления: текст, фото или видео с подписью.
admin-ann-album-unsupported = Альбомы не подходят: отправьте одно сообщение.
admin-ann-preview = Так объявление увидят владельцы ботов: { $total }. Отправить?
admin-button-ann-send = 📣 Отправить
admin-ann-progress = Отправка: { $done } из { $total }. Доставлено { $sent }, заблокировали бота { $blocked }, ошибки { $failed }.
admin-ann-done = ✅ Объявление отправлено. Доставлено { $sent }, заблокировали бота { $blocked }, ошибки { $failed }.
admin-ann-cancelled = Отправка остановлена. Доставлено { $sent } из { $total }.
admin-ann-expired = Время ожидания вышло. Начните заново.
admin-ann-no-recipients = Получателей нет.
alert-job_failed = 🔴 Задачи падают: { $queue } / { $jobName }, { $count } за 5 мин. Причина: { $reason }. Примеры: { $sampleJobIds }
alert-queue_backlog = 🟠 Очередь { $queue }: { $waiting } задач ждут дольше 10 минут.
alert-queue_backlog_resolved = 🟢 Очередь { $queue } разобрана, в ожидании { $waiting }.
alert-publish_lag = 🟠 Публикации опаздывают: { $count } постов, самое старое на { $lagMinutes } мин.
alert-primary_bot_webhook_error = 🔴 Основной бот @{ $username }: ошибка вебхука: { $error }
alert-primary_bot_revoked = 🔴 Токен основного бота @{ $username } отозван. Обновите BOT_TOKEN.
alert-tenant_bots_problems = 🟠 Боты с ошибками вебхука: { $webhookErrors }, с отозванным токеном: { $revoked }. Например: { $usernames }
alert-worker_heartbeat_missing = 🔴 Воркер не отвечает больше { $minutes } мин. Посты не публикуются.
alert-worker_heartbeat_restored = 🟢 Воркер снова работает, версия { $version }.
alert-daily_digest =
    ☀️ Сводка за сутки
    { $stats }
    Алерты за 24 ч: { $alertsTotal }
    { $alertLines }
alert-digest-quiet = Алертов не было ✅
