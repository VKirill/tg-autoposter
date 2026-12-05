tenants-error-token-format = Это не похоже на токен. Токен выглядит так: 123456789:AAE…, его выдаёт @BotFather.
tenants-error-token-rejected = Telegram не принял этот токен. Проверьте, что вы скопировали его полностью, или выпустите новый в @BotFather.
tenants-error-bot-already-connected = Бот @{ $username } уже подключён к сервису.
tenants-error-token-mismatch = Это токен другого бота. Нужен новый токен именно для @{ $username }.
tenants-error-bot-not-managed = Этот бот подключён по токену. Пришлите новый токен из @BotFather.
tenants-error-bot-not-found = Бот не найден.
tenants-error-webhook-failed = Не удалось настроить получение обновлений для бота. Попробуйте ещё раз через минуту.
tenants-updatebot-primary = Токен основного бота задаётся в переменной BOT_TOKEN на сервере.
tenants-error-primary-unavailable = Основной бот сервиса сейчас недоступен. Попробуйте позже.

tenants-cmd-start = Главное меню
tenants-cmd-bot = Настройки бота
tenants-cmd-newpost = Новый пост
tenants-cmd-schedule = Контент-план
tenants-cmd-notes = Заметки
tenants-cmd-channels = Каналы
tenants-cmd-addchannel = Подключить канал
tenants-cmd-addgroup = Подключить группу
tenants-cmd-team = Команда
tenants-cmd-settings = Настройки
tenants-cmd-statistic = Статистика
tenants-cmd-advertisers = Рекламодатели
tenants-cmd-broadcast = Рассылка
tenants-cmd-updatebot = Обновить токен бота
tenants-cmd-lang = Язык / Language
tenants-cmd-help = Помощь
tenants-cmd-cancel = Отменить текущий ввод
tenants-cmd-admin = Админка

tenants-onboarding-guide =
    👋 Привет! Я помогаю вести Telegram-каналы: планирую, публикую, закрепляю и удаляю посты по расписанию. Всё бесплатно.

    Работа идёт через вашего собственного бота. Самый быстрый способ — кнопка «🤖 Создать бота» внизу: Telegram создаст бота и сразу передаст его мне.

    Можно создать бота вручную:
    1. Откройте @BotFather и отправьте /newbot.
    2. Придумайте имя, например «Мой постинг».
    3. Придумайте username, он должен заканчиваться на bot, например my_posting_bot.
    4. BotFather пришлёт токен вида 123456789:AAE…
    5. Нажмите «🔑 Вставить токен» и отправьте токен сюда. Сообщение с токеном я сразу удалю.
tenants-onboarding-paste-hint = Уже есть токен от @BotFather?
tenants-btn-create-bot = 🤖 Создать бота
tenants-btn-paste-token = 🔑 Вставить токен
tenants-btn-open-bot = Открыть @{ $username }
tenants-btn-source-code = Исходный код и установка
tenants-managed-suggested-name = Мой постинг
tenants-token-ask = Пришлите токен бота одним сообщением.
tenants-token-connected = ✅ Бот @{ $username } подключён. Откройте его и нажмите «Старт», дальше работа идёт там.
tenants-managed-connected = ✅ Бот @{ $username } создан и подключён. Откройте его и нажмите «Старт».
tenants-token-delete-failed = Не смог удалить сообщение с токеном. Удалите его сами, чтобы токен не остался в переписке.
tenants-token-not-accepted = Это частный экземпляр сервиса, подключить сюда другого бота нельзя. Сообщение с токеном я удалил.
tenants-your-bots = Ваши боты в сервисе:
tenants-private-instance = Это частный бот для публикаций. Вы можете бесплатно установить такой же сервис для себя.
tenants-owner-claimed = Вы стали владельцем этого экземпляра сервиса. Другие пользователи будут видеть сообщение о частном боте.
tenants-managed-owner-changed = Владелец бота @{ $username } сменился, поэтому я отключил бота. Создайте нового бота через /start.
tenants-error-managed-token = Не удалось получить токен созданного бота. Попробуйте создать бота ещё раз.

tenants-menu-title = Главное меню @{ $username }. Выберите раздел:
tenants-menu-bot = 🤖 Бот
tenants-menu-lang = 🌐 Язык
tenants-bot-private = Это частный бот. Пользоваться им могут только его владельцы и редакторы каналов.
tenants-btn-get-own-bot = Завести своего бота
tenants-onboarding-hint = Чтобы подключить своего бота, отправьте /start.
tenants-access-denied-short = Нет доступа.
tenants-bot-card =
    🤖 Бот @{ $username }
    Тип: { $kind ->
        [primary] основной бот сервиса
        [managed] создан через сервис
       *[token] подключён по токену
    }
    Статус: { $status ->
        [active] работает
        [error] есть ошибки
        [revoked] токен отозван
       *[disabled] отключён
    }
    Токен обновлён: { $tokenUpdatedAt }
    Обновления: { $mode ->
        [webhook] вебхук
       *[polling] опрос
    }
    Последняя ошибка: { $lastError }
tenants-btn-update-token = 🔄 Обновить токен
tenants-btn-rotate-managed = 🔄 Выпустить новый токен
tenants-rotate-managed-confirm = Выпустить новый токен для @{ $username }? Старый перестанет работать.
tenants-updatebot-ask = Пришлите новый токен этого бота из @BotFather (команда /token или /revoke). Сообщение с токеном я сразу удалю.
tenants-token-rotated = ✅ Токен обновлён, бот работает.
tenants-token-use-updatebot = Похоже, это токен бота. Я удалил сообщение. Чтобы сменить токен, используйте /updatebot.
tenants-lang-choose = Выберите язык:
tenants-lang-set = Готово, язык: русский.
tenants-lang-button-ru = 🇷🇺 Русский
tenants-lang-button-en = 🇬🇧 English
tenants-lang-auto = Автоматически (язык Telegram)

tenants-help-text =
    ℹ️ Как пользоваться ботом

    Отправьте боту текст, фото, видео или альбом: бот сохранит черновик и предложит канал и время.

    /newpost — новый пост
    /schedule — контент-план
    /notes — заметки и шаблоны
    /channels — каналы и группы
    /addchannel — подключить канал
    /addgroup — подключить группу или форум
    /team — команда
    /settings — настройки
    /statistic — статистика
    /advertisers — рекламодатели
    /broadcast — рассылка подписчикам
    /updatebot — обновить токен бота
    /lang — язык
    /help — помощь
    /cancel — отменить текущий ввод
tenants-help-admin-line = /admin — панель администратора
tenants-help-menu-button = ℹ️ Помощь
tenants-help-button-support = 💬 Поддержка
tenants-help-button-updates = 📢 Новости сервиса
tenants-help-button-source = ⭐ Исходный код

tenants-notify-bot-revoked = ⚠️ Токен бота @{ $username } больше не действует, бот остановлен. Пришлите новый токен из @BotFather сюда: нажмите /start → «🔑 Вставить токен».
tenants-notify-managed-refreshed = Токен бота @{ $username } был отозван, я выпустил новый. Бот продолжает работать.
tenants-notify-bot-error = ⚠️ Telegram больше суток не может доставить обновления боту @{ $username }. Ошибка: { $error }
tenants-notify-webhook-url-changed = ⚠️ Бот @{ $username } подключили к другому сервису, и он перестал получать команды. Один токен нельзя использовать в двух сервисах. Выпустите новый токен в @BotFather и пришлите его сюда через /start → «🔑 Вставить токен».
