integrations-menu-ai = ✨ Пост с ИИ
integrations-ai-shorten = ✂️ Сократить с ИИ
integrations-ai-shorten-length = До скольких знаков сократить?
integrations-ai-headlines = 💡 Заголовки
integrations-ai-headlines-result = Выберите заголовок — он встанет первой строкой:
integrations-ai-working = ⏳ ИИ работает над текстом…
integrations-ai-proposal = Вариант ИИ ({ $length } знаков). Осталось запросов сегодня: { $remaining }.
integrations-ai-accept = ✅ Применить
integrations-ai-retry = 🔁 Ещё вариант
integrations-ai-discard = ✖️ Оставить как было
integrations-ai-applied = Текст поста /post{ $number } обновлён.
integrations-ai-choose-channel = Для какого канала пост?
integrations-ai-brief-prompt = Опишите, о чём пост: тема, главная мысль, призыв.
integrations-ai-brief-too-long = Описание длиннее 2000 знаков. Сократите его.
integrations-ai-disabled = ИИ-помощник не настроен на этом сервере.
integrations-ai-quota-exceeded = Лимит { $limit } запросов к ИИ на сегодня исчерпан.
integrations-ai-error-rate-limited = ИИ сейчас перегружен. Попробуйте через минуту.
integrations-ai-error-timeout = ИИ не ответил за 30 секунд.
integrations-ai-error-failed = ИИ вернул пустой ответ. Попробуйте ещё раз.
integrations-ai-too-long = ИИ не уложился в { $limit } знаков.
integrations-ai-post-not-editable = Этот пост уже опубликован, ИИ-правка недоступна.
integrations-gcal-card-button = 📅 Google Календарь
integrations-gcal-event-title = ПОСТ
integrations-gcal-instructions = Бот будет ставить в ваш Google Календарь событие «ПОСТ» на время каждой публикации канала. Ни текст поста, ни заказчик в календарь не попадают.

  1. Создайте календарь в Google Календаре.
  2. «Настройки и общий доступ» → «Доступ для отдельных пользователей» → добавьте { $email } с правом «Внесение изменений в мероприятия».
  3. Чтобы заказчики видели календарь, включите там же «Сделать общедоступным».
  4. Пришлите сюда идентификатор календаря («Интеграция календаря» → «Идентификатор календаря») или ссылку на него.
integrations-gcal-connect = 🔗 Подключить
integrations-gcal-other = 🔁 Другой календарь
integrations-gcal-sync-now = 🔄 Обновить
integrations-gcal-disconnect = 🚫 Отключить
integrations-gcal-disconnect-confirm = Отключить календарь «{ $title }»? Уже созданные события останутся в нём.
integrations-gcal-connected = ✅ Календарь «{ $title }» подключён. События появятся в течение минуты.
integrations-gcal-status = Календарь: «{ $title }». Обновлён: { $time }.
integrations-gcal-status-error = ⚠️ Нет доступа к календарю «{ $title }». Проверьте, что { $email } может вносить изменения в мероприятия.
integrations-gcal-disabled = Синхронизация с Google Календарём не настроена на этом сервере.
integrations-gcal-bad-id = Не похоже на идентификатор или ссылку Google Календаря.
integrations-gcal-no-access = Нет доступа к календарю. Добавьте { $email } с правом «Внесение изменений в мероприятия».
integrations-gcal-sync-failed = ⚠️ Не удалось обновить Google Календарь «{ $title }»: нет доступа.

integrations-sheets-detail-busy = Занято
integrations-sheets-detail-type = Тип поста
integrations-sheets-detail-title = Заголовки
integrations-sheets-type-busy = Публикация
integrations-sheets-type-regular = Пост
integrations-sheets-type-ad = Реклама

# Google Sheets content plan
integrations-menu-sheets = 📊 Google Таблицы
integrations-sheets-disabled = Синхронизация с Google Таблицами не настроена на этом сервере.
integrations-sheets-instructions = Добавьте сервисный аккаунт { $email } в таблицу с правами редактора (Поделиться → вставьте email), затем отправьте ссылку на таблицу или её ID. /cancel — отмена.
integrations-sheets-bad-link = Не похоже на ссылку или ID Google Таблицы. Попробуйте ещё раз. /cancel — отмена.
integrations-sheets-no-access = Сервисный аккаунт { $email } не имеет доступа к таблице. Откройте ему доступ с правами редактора.
integrations-sheets-not-found = Таблица не найдена. Проверьте ссылку.
integrations-sheets-connected = Таблица «{ $title }» подключена. Синхронизирую расписание…
integrations-sheets-sync-now = 🔄 Обновить
integrations-sheets-delete = 🗑 Отключить
integrations-sheets-delete-confirm = Отключить таблицу «{ $title }»? Данные в ней останутся.
integrations-sheets-detail = Насколько подробно показывать план?
integrations-sheets-detail-change = Детализация изменена на «{ $detail }». Синхронизирую…
integrations-sheets-sync-failed = ⚠️ Не удалось обновить таблицу «{ $title }»: нет доступа.
integrations-sheets-scope = Для каких каналов вести план?
integrations-sheets-scope-all = Все каналы
integrations-sheets-tab = Контент-план
integrations-sheets-header = Дата|Время|Канал|Тип|Статус|Заголовок
integrations-sheets-status-scheduled = Запланирован
integrations-sheets-status-publishing = Публикуется
integrations-sheets-status-published = Опубликован

# Import into notes
integrations-menu-import = 📥 Импорт
integrations-import-notion = Notion
integrations-import-archive = Архив Telegram
integrations-archive-instructions = Telegram Desktop → чат со старым ботом → «⋮» → «Экспорт истории чата» → формат JSON, без медиа. Пришлите сюда файл result.json (до 20 МБ).
integrations-archive-scanning = ⏳ Читаю архив…
integrations-archive-empty = В архиве нет текстовых сообщений.
integrations-archive-too-big = Файл больше 20 МБ. Экспортируйте без медиа или по частям.
integrations-archive-not-json = Нужен файл result.json из экспорта.
integrations-archive-invalid = Это не похоже на экспорт Telegram в JSON.
integrations-archive-expired = Запрос устарел, пришлите файл снова.
integrations-archive-choose-sender = Чьи сообщения импортировать? Обычно это старый бот.
integrations-archive-progress = ⏳ Обработано { $done } из { $total }…
integrations-archive-done = ✅ Импорт завершён: заметок { $imported } (/note{ $first } – /note{ $last }), дубликатов { $duplicates }, без текста { $empty }, служебных { $service }, без медиа { $missingMedia }, требуют правки { $issues }.
integrations-archive-no-media-prefix = [без медиа]{ " " }
integrations-notion-instructions = 1. Откройте notion.so/my-integrations → «New integration» (Internal).
  2. Скопируйте «Internal Integration Secret» и пришлите сюда — я сразу удалю сообщение.
  3. На странице Notion: «…» → «Connections» → добавьте интеграцию.
integrations-notion-token-saved = Токен Notion сохранён в зашифрованном виде.
integrations-notion-token-invalid = Notion не принял токен. Проверьте и пришлите снова.
integrations-notion-token-not-deleted = ⚠️ Не удалось удалить сообщение с токеном — удалите его вручную.
integrations-notion-token-missing = Сначала подключите Notion.
integrations-notion-page-prompt = Пришлите ссылку на страницу Notion.
integrations-notion-bad-link = Не вижу id страницы в ссылке.
integrations-notion-not-found = Страница не найдена или не подключена к интеграции.
integrations-notion-working = ⏳ Импортирую страницу…
integrations-notion-done = ✅ Создана заметка /note{ $number }: { $length } знаков, картинок: { $images }.
integrations-import-skipped = Пропущено блоков: { $skipped }.
integrations-import-issues = Перед публикацией поправьте: { $issues }.
integrations-notion-replace-token = 🔑 Заменить токен
integrations-notion-delete-token = 🗑 Удалить токен
