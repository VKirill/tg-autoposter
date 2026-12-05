posts-no-permission = У вас нет права создавать посты в этом боте.
posts-unsupported = Этот тип сообщения нельзя опубликовать. Пришлите текст, фото, видео, документ, аудио или альбом.
posts-draft-menu =
    📝 Черновик /post{ $number }
    Канал: { $channel }
posts-channel-none = не выбран
posts-btn-choose-channel = Выбрать канал
posts-btn-publish-now = Опубликовать сейчас
posts-btn-schedule = Запланировать
posts-btn-next-slot = В ближайший слот
posts-btn-edit = Изменить
posts-btn-delete = Удалить
posts-choose-channel = Куда публикуем?
posts-edit-prompt = Пришлите новое содержимое поста /post{ $number } следующим сообщением.
posts-confirm-delete = Удалить черновик /post{ $number }?
posts-deleted = Черновик удалён.
posts-note-saved = Сохранено в заметки: /note{ $number }
posts-content-updated = Содержимое /post{ $number } обновлено.
posts-issue-empty = Пустое сообщение.
posts-issue-text_too_long = Текст длиннее { $limit } символов: { $length }.
posts-issue-caption_too_long = Максимальная длина подписи к медиа — { $limit } знака. Сейчас: { $length }.
posts-issue-album_too_large = В альбоме больше { $limit } файлов: { $count }.
posts-issue-album_mixed_documents = Документы и аудио можно группировать только с файлами того же типа.
posts-issue-album_unsupported_media = GIF и голосовые нельзя отправить альбомом.
posts-issue-album_buttons_dropped = У альбомов не бывает кнопок, кнопки не будут показаны.
posts-issue-link_preview_needs_single_photo = Этот формат работает только с одной картинкой.
posts-issue-preview_image_missing = Картинка для предпросмотра пропала. Подготовьте её заново.
posts-error-not-found = Пост не найден.
posts-error-forbidden = Нет доступа к этому посту.
posts-error-content-invalid = Содержимое не прошло проверку.
posts-error-wrong-status = Это действие недоступно для поста в текущем статусе.
posts-error-media-changed = Медиа поста изменились, повторите действие.
posts-confirm-publish-now = Опубликовать /post{ $number } в «{ $channel }» сейчас?
posts-publishing = 🚀 Публикую…
posts-picker-day-empty = { $channel } · { $date } · нет постов
posts-picker-day-busy =
    { $count ->
        [one] { $channel } · { $date } · { $count } пост: { $times }
        [few] { $channel } · { $date } · { $count } поста: { $times }
       *[other] { $channel } · { $date } · { $count } постов: { $times }
    }
posts-picker-hint = Выберите день и время ({ $timezone })
posts-picker-chosen = Выбрано: { $when } ({ $relative })
posts-picker-show-calendar = 🗓 Показать календарь
posts-picker-hide-calendar = 🗓 Скрыть календарь
posts-picker-choose-hour = ——— Выберите час ———
posts-picker-choose-hour-btn = Выберите час ↘
posts-picker-choose-minutes = Выберите минуты ↘
posts-picker-hours-collapsed = Часы: { $hour } ↘
posts-picker-minutes-collapsed = Минуты: { $minute } ↘
posts-picker-minutes-divider = ——— Минуты: { $minute } ———
posts-picker-manual = ⌨️ Ввести вручную
posts-picker-apply = Применить время
posts-picker-confirm =
    Запланировать в «{ $channel }»
    { $relative } ({ $when })?
posts-picker-confirm-settings = Настройки поста:
posts-picker-make-changes = Внести исправления
posts-picker-confirm-yes = Да, запланировать
posts-datetime-ask = Когда публикуем? Примеры: 26.11 11:00, завтра 9:00, через 2 часа, +30m. Часовой пояс канала: { $timezone }.
posts-datetime-datetime_unrecognized = Не понял дату.
posts-datetime-datetime_invalid = Такой даты нет.
posts-datetime-datetime_in_past = Это время уже прошло.
posts-scheduled = 🗓 /post{ $number } запланирован на { $when } в «{ $channel }».
posts-cancelled = Публикация /post{ $number } отменена.
posts-error-channel-missing = Сначала выберите канал.
posts-error-in-past = Время уже прошло.
posts-error-too-far = Можно планировать не дальше чем на год.
posts-error-in-progress = Пост уже публикуется.
posts-slots-empty = У канала нет слотов. Добавьте их в /slots.
posts-slots-full = Свободных слотов на 4 недели вперёд нет.
posts-slots-limit = Не больше 100 слотов на канал.
posts-slots-title = Слоты «{ $channel }» ({ $timezone }):
posts-slots-ask = Пришлите слоты, например: «пн-пт 09:00 18:00», «ежедневно 12:00», «сб 11:00 реклама».
posts-slots-added = Добавлено слотов: { $count }.
posts-slot-spec-invalid = Не понял расписание слотов.
posts-btn-add-slots = Добавить слоты
posts-slots-menu-label = 🕘 Слоты
posts-slot-profile-ad = Рекламные слоты:
posts-published = 🚀 Пост /post{ $number } опубликован в «{ $channel }».
posts-btn-open = Открыть
posts-failed = ❌ /post{ $number } не опубликован в «{ $channel }»: { $reason }
posts-unknown = ⚠️ /post{ $number } мог не опубликоваться: связь оборвалась во время отправки. Проверьте «{ $channel }».
posts-btn-mark-published = ✅ Он опубликован
posts-btn-publish-again = 🔁 Опубликовать снова
posts-fail-rights_missing = нет прав у бота
posts-fail-channel_inactive = канал отключён
posts-fail-channel_not_found = канал не найден
posts-fail-content_invalid = содержимое не прошло проверку
posts-fail-bot_unavailable = бот недоступен
posts-fail-bot_forbidden = бота убрали из канала
posts-fail-chat_not_found = чат не найден
posts-fail-topic_unavailable = тема форума недоступна
posts-fail-media_unavailable = файл недоступен, пришлите заново
posts-fail-bad_request = Telegram отклонил сообщение
posts-fail-rate_limited = Telegram просит подождать
posts-fail-telegram_unavailable = Telegram недоступен
posts-fail-network_error = сбой связи
posts-fail-partial_publish = опубликована только часть
posts-fail-interrupted = публикация прервалась
posts-menu-new = 📝 Новый пост
posts-menu-schedule = 🗓 Контент-план
posts-menu-notes = 🗂 Заметки
posts-newpost-prompt = Пришлите или перешлите сюда пост: текст, фото, видео, документ или альбом.
posts-newdraft-prompt = Следующее сообщение сохраню в заметки.
posts-plan-title = Контент-план «{ $channel }» на 14 дней:
posts-plan-empty = На ближайшие 14 дней ничего не запланировано.
posts-page = { $page }/{ $pages }
posts-snippet-media = [медиа]
posts-card =
    /post{ $number } · { $status }
    Канал: { $channel }
    Когда: { $when }
    Редактор: { $editor }
    Тип: { $kind }
    Заметка: /note{ $note }{ $options }{ $error }
posts-status-draft = черновик
posts-status-scheduled = запланирован
posts-status-publishing = публикуется
posts-status-published = опубликован
posts-status-failed = ошибка
posts-status-cancelled = отменён
posts-status-deleted = удалён
posts-status-unknown = статус неизвестен
posts-kind-regular = обычный
posts-kind-ad = 💰 реклама
posts-btn-reschedule = Перенести
posts-btn-cancel = Отменить публикацию
posts-confirm-cancel = Отменить публикацию /post{ $number }?
posts-edit-media-unsupported = У опубликованного поста можно изменить только текст и подпись.
posts-message-missing = Сообщение в канале не найдено.
posts-edit-failed = Не удалось изменить пост: { $reason }
notes-title = Заметки:
notes-empty = Заметок пока нет.
notes-kind-all = Все
notes-kind-draft = Черновики
notes-kind-template = Шаблоны
notes-kind-creative = Креативы
notes-kind-imported = Импорт
notes-card =
    /note{ $number } · { $kind }
    { $title }
    Источник: { $source }
    Создана: { $created }
    Постов: { $used }
notes-btn-use = Сделать пост
notes-btn-rename = Переименовать
notes-btn-delete = Удалить
notes-rename-ask = Пришлите новое название (до 100 символов) или «-», чтобы убрать.
notes-confirm-delete = Удалить /note{ $number }?
notes-deleted = Заметка удалена.
notes-in-use = Заметка используется в запланированном посте.
notes-source-telegram = Telegram
notes-source-notion = Notion
notes-source-ai = ИИ
notes-source-import = импорт

## Post lifecycle: settings, pin, unpin, delete, reminders
posts-btn-settings = Настройки
posts-settings-title = ⚙️ Настройки поста /post{ $postNo }
posts-settings-back = ← Назад
posts-settings-saved = Сохранил настройки поста /post{ $postNo }.
posts-duration-hours = { $value } ч
posts-duration-days = { $value } д
posts-duration-minutes = { $value } мин
posts-duration-delete-48h = 48 ч (47:50)
posts-duration-prompt = Пришлите срок: например 36, 36ч, 90мин или 3д.
posts-duration-invalid = Не понял срок. Пример: 36ч или 2д.
posts-duration-cancelled = Ввод отменён.
posts-lifecycle-issue-lifecycle-minutes-out-of-range = Срок должен быть от { $min } до { $max } минут.
posts-lifecycle-issue-unpin-requires-pin = Сначала включите закрепление.
posts-lifecycle-warning-delete-after-48h-reminder = Бот может удалить пост только в течение 48 часов. Позже мы пришлём напоминание удалить его вручную.
posts-lifecycle-warning-unpin-after-delete-skipped = Пост удалится раньше, чем открепится, поэтому открепление не нужно.
posts-lifecycle-delete-reminder = 🗑 Пост /post{ $postNo } в «{ $channel }» пора удалить из канала.
posts-lifecycle-open-post = Открыть пост
posts-lifecycle-deleted-manually = ✅ Удалил вручную
posts-lifecycle-remind-tomorrow = ⏰ Напомнить завтра
posts-lifecycle-marked-deleted = Отметил пост /post{ $postNo } как удалённый.
posts-lifecycle-remind-scheduled = Напомню через сутки.
posts-lifecycle-deleted = 🗑 Пост /post{ $postNo } удалён из «{ $channel }».
posts-lifecycle-rights-missing = Не получилось: у бота нет прав в «{ $channel }» ({ $rights }).
posts-lifecycle-failed = Не получилось выполнить «{ $step }» для /post{ $postNo }.
posts-lifecycle-step-pin = закрепление
posts-lifecycle-step-unpin = открепление
posts-lifecycle-step-delete = удаление
posts-lifecycle-step-delete-reminder = напоминание об удалении

## Recurring posts
posts-repeat-button = 🔁 Повтор
posts-repeat-daily = Каждый день в { $time }
posts-repeat-every-hours = Каждые { $hours } ч
posts-repeat-every-days = Каждые { $days } дн. в { $time }
posts-repeat-weekdays = По дням: { $days } в { $time }
posts-repeat-pick-days = Выберите дни недели
posts-repeat-save = Сохранить
posts-repeat-limit = Ограничить…
posts-repeat-off = Выключить повтор
posts-repeat-next = Ближайшие повторы: { $dates }
posts-repeat-summary = 🔁 { $rule }
posts-repeat-until = до { $date }
posts-repeat-count = { $count } раз
posts-repeat-child-of = Повтор поста /post{ $parentNo }
posts-repeat-hours-prompt = Через сколько часов повторять? Число от 1 до 168.
posts-repeat-limit-prompt = Пришлите дату окончания (31.12) или число повторов (10 раз).
posts-repeat-issue-repeat-invalid-interval = Интервал вне допустимых границ.
posts-repeat-issue-repeat-invalid-time = Время в формате ЧЧ:ММ.
posts-repeat-issue-repeat-invalid-until = Дата окончания уже прошла.
posts-repeat-issue-repeat-invalid-count = Число повторов от 1 до 365.
posts-repeat-not-for-child = Повтор настраивается у исходного поста.
posts-weekday-short =
    { $day ->
        [0] Пн
        [1] Вт
        [2] Ср
        [3] Чт
        [4] Пт
        [5] Сб
       *[6] Вс
    }

## Send options, forum topics, batch editing
posts-options-silent-on = 🔕 Без звука: да
posts-options-silent-off = 🔔 Без звука: нет
posts-options-protect-on = 🔒 Запрет пересылки: да
posts-options-protect-off = 🔓 Запрет пересылки: нет
posts-options-published-locked = Пост уже опубликован: настройка применится только к новым публикациям.
posts-options-topic = 🧵 Тема: { $topic }
posts-options-topic-general = Общая
posts-topic-not-found = Тема для /post{ $postNo } удалена в группе. Выберите другую тему.
posts-batch-button = ☑️ Выбрать несколько
posts-batch-selected = Выбрано: { $count } из { $limit }
posts-batch-limit = Можно выбрать не больше { $limit } постов.
posts-batch-shift = Сдвинуть на { $delta }
posts-batch-shift-custom = Сдвиг…
posts-batch-shift-prompt = На сколько сдвинуть? Например +2ч, -1д, 30мин.
posts-batch-pin-on = 📌 Закреплять
posts-batch-pin-off = Не закреплять
posts-batch-delete-after = 🗑 Удалить через { $duration }
posts-batch-delete-off = Не удалять
posts-batch-silent-on = 🔕 Без звука
posts-batch-silent-off = 🔔 Со звуком
posts-batch-cancel = ✖️ Отменить выбранные
posts-batch-cancel-confirm = Отменить { $count } постов?
posts-batch-clear = Снять выбор
posts-batch-done = Готово
posts-batch-result = Изменено: { $changed }. Пропущено: { $skipped }.
posts-batch-skip-not-scheduled = /post{ $postNo }: не запланирован
posts-batch-skip-forbidden = /post{ $postNo }: нет прав
posts-batch-skip-in-past = /post{ $postNo }: время уже прошло
posts-batch-skip-invalid-options = /post{ $postNo }: недопустимые настройки
posts-batch-skip-not-found = /post{ $postNo }: не найден
posts-batch-skip-failed = /post{ $postNo }: ошибка, попробуйте ещё раз

## Templates in posts (Task 31)
posts-options-template-on = 🎨 Шаблон: да
posts-options-template-off = 🎨 Шаблон: нет
posts-render-warning-album-buttons-dropped = Кнопки нельзя прикрепить к альбому — пост выйдет без кнопок.
posts-render-failed = Не удалось собрать пост /post{ $postNo } по шаблону.
posts-fail-render_failed = пост не собирается по шаблону
posts-render-warning-rich-media-dropped = В расширенном сообщении это медиа не поддерживается и будет убрано.
posts-render-warning-rich-buttons-dropped = В расширенном сообщении кнопки не поддерживаются и будут убраны.

posts-publish-gate-timeout = ⚠️ Пост /post{ $postNo } не опубликован: подготовка медиа не завершилась за 10 минут
posts-publish-content-invalid = ⚠️ Пост /post{ $postNo } не опубликован: после оформления текст превысил лимит Telegram

posts-pin-none = Не закреплять
posts-pin-forever = Закрепить навсегда
posts-pin-forever-value = Закреплён навсегда
posts-pin-for-value = Закрепить на { $duration }
posts-pin-preset = на { $duration }
posts-pin-screen = 📌 Закрепление поста

    Если выбрать срок, бот закрепит пост при публикации и снимет закрепление автоматически.
posts-delete-none = Не удалять
posts-delete-after-value = Удалить через { $duration }
posts-delete-after-reminder-value = Удалить через { $duration } (напоминание)
posts-delete-screen = ⏳ Автоудаление поста

    Выберите, через сколько времени удалить пост после публикации.

    По правилам Telegram бот может удалить сообщение только в течение 48 часов. Если выбрать больший срок, бот пришлёт напоминание со ссылкой на пост для ручного удаления.
