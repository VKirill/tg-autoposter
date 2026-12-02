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
posts-error-not-found = Пост не найден.
posts-error-forbidden = Нет доступа к этому посту.
posts-error-content-invalid = Содержимое не прошло проверку.
posts-error-wrong-status = Это действие недоступно для поста в текущем статусе.
posts-confirm-publish-now = Опубликовать /post{ $number } в «{ $channel }» сейчас?
posts-publishing = 🚀 Публикую…
posts-choose-date = Выберите день:
posts-choose-time = Выберите время ({ $timezone }):
posts-day-today = Сегодня
posts-day-tomorrow = Завтра
posts-btn-other-datetime = Другая дата
posts-btn-other-time = Другое время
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
