---
title: User guide
status: active
updated: 2026-12-04
tags: [users, guide, telegram]
---

[← Self-hosting](self-hosting.md) · [Back to README](../README.md) · [Load testing →](load-testing.md)

# User guide

## Русский

### Начало работы

**Облачный сервис.** В hosted-установке владельца откройте [@vechkasov_post_bot](https://t.me/vechkasov_post_bot) и отправьте `/start`. Сервис бесплатный, без ограничений на число каналов и без оплаты. Нажмите «🤖 Создать бота», чтобы Telegram создал для вас управляемого бота, или создайте бота в @BotFather и выберите «🔑 Вставить токен». После подключения откройте уже **своего бота** и нажмите «Start»: вся дальнейшая работа идёт в нём, а не в основном боте сервиса.

**Свой сервер.** Откройте бота вашей установки и отправьте `/start`. Если список администраторов пуст и вы первый пользователь, вы становитесь владельцем установки. Если администраторы уже заданы, доступ есть только у них и членов команд каналов.

Один бот обслуживает одного владельца и его команды. Не подключайте один и тот же токен к двум сервисам: последний webhook перезапишет предыдущий.

### Навигация и отмена

На корневых экранах есть кнопка «🏠 Главное меню»; на более глубоких экранах — «⬅️ Назад». У каждого шага, где бот ждёт ответ, есть кнопка «✖️ Отмена».

`/cancel`, любая другая команда бота или кнопка «🏠 Главное меню» сразу закрывают активный диалог ввода. Кнопка «✖️ Отмена» делает то же самое. Частично введённые данные не сохраняются.

### Подключение канала, группы или форума

1. В своём боте отправьте `/addchannel` для канала или `/addgroup` для группы и форума.
2. Нажмите кнопку выбора чата. Telegram предложит добавить бота администратором.
3. Дождитесь сообщения о подключении и откройте карточку канала через `/channels`.

Права, которые сервис просит у Telegram:

| Чат              | Права бота                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------- |
| Канал            | публиковать сообщения, редактировать сообщения, удалять сообщения, приглашать пользователей |
| Группа или форум | удалять сообщения, закреплять сообщения, приглашать пользователей                           |

Для приветственных сообщений дополнительно нужно право отправлять приветствия. Если какого-то права нет, карточка канала показывает предупреждение, а кнопка «🔄 Проверить права» проверяет права заново. В канале закрепление требует права редактирования, в группе — права закрепления. Автоматическое одобрение заявок требует права приглашать пользователей.

### Создание и планирование поста

1. Отправьте `/newpost` или просто пришлите боту текст, фото, видео, документ, аудио или альбом. Можно переслать готовое сообщение.
2. Бот сохранит черновик `/post<N>`. Выберите канал кнопкой «Выбрать канал».
3. Выберите действие: «Опубликовать сейчас», «Запланировать» или «В ближайший слот».
4. Кнопка «Запланировать» (и перенос времени из карточки поста) открывает кнопочный выбор времени:
   - в шапке показана занятость выбранного дня — сколько постов уже запланировано и на какое время;
   - лента из трёх дней со стрелками перелистывания и раскрывающийся календарь на месяц («🗓 Показать календарь»);
   - сетка часов 4×6 (прошедшие и недоступные слоты помечены `•`) и сетка минут с шагом 5 минут (`00`–`55`);
   - экран подтверждения с каналом, относительным временем, активными настройками закрепления/удаления и кнопками «Да, запланировать» и «Внести исправления».
     Кнопка «⌨️ Ввести вручную» принимает дату текстом: `26.11 11:00`, `завтра 9:00`, `через 2 часа` или `+30m` в часовом поясе канала.
5. Откройте `/schedule`, чтобы увидеть контент-план на ближайшие 14 дней, карточку поста, перенос, отмену и выбор нескольких постов для пакетного редактирования.

Сетка слотов настраивается в разделе «🕘 Слоты» главного меню или командой `/slots`. Пример строки: `пн-пт 09:00 18:00`, `ежедневно 12:00` или `сб 11:00 реклама`. Отдельные рекламные слоты помечаются словом `реклама`. Черновик можно поставить в ближайший свободный слот в пределах четырёх недель.

Текст поста может быть до 4096 символов, подпись к медиа — до 1024 символов, в альбоме от 2 до 10 элементов. Бот проверяет это до планирования и предлагает варианты для длинных постов: картинку над текстом, rich-сообщение, ручное сокращение или сокращение через AI, если он включён на сервере.

### Публикация, закрепление и удаление

На карточке черновика, запланированного или опубликованного поста и в настройках поста отображаются текущие значения: например, «📌 Не закреплять», «Закрепить на 2 ч», «Закреплён навсегда», «⏳ Не удалять» или «Удалить через 24 ч». Также здесь доступны тихая отправка, защита от пересылки и выбор темы в форуме.

Нажатие на кнопку закрепления открывает отдельный экран с вариантами «Закрепить навсегда», «Не закреплять», 16 быстрыми пресетами длительности от 1 ч до 10 д и кнопкой «⌨️ Ввести вручную». Выбор длительности включает закрепление и автоматически открепляет пост по истечении срока.

Нажатие на кнопку удаления открывает экран автоудаления с 16 пресетами от 1 ч до 10 д, вариантом «Не удалять» и «⌨️ Ввести вручную». Telegram разрешает боту удалять сообщения только в течение 48 часов после отправки, поэтому автоматическое удаление выполняется не позднее чем через 47 часов 50 минут. Если выбран более поздний срок или удаление уже невозможно, бот пришлёт редактору напоминание с кнопками «✅ Удалил вручную» и «⏰ Напомнить завтра».

Повторяющийся пост настраивается кнопкой «🔁 Повтор» в карточке исходного поста: ежедневно, каждые несколько часов или дней, по выбранным дням недели, с датой окончания или ограничением числа запусков. Отмена исходного повторения останавливает будущие копии.

### Шаблоны, кнопки и медиа

Откройте канал через `/channels` и перейдите в «🎨 Шаблон». Обычные и рекламные посты имеют отдельные профили. В шаблоне настраиваются:

- подпись с сохранением форматирования;
- кнопки со ссылками и кнопка комментариев;
- реакции с счётчиками;
- скрытое продолжение: короткий ответ открывается во всплывающем окне, длинный — в личном чате с ботом;
- викторина с правильным ответом, объяснением и статистикой;
- настройки по умолчанию: закрепление, открепление, удаление (через те же экраны пресетов; подставляются в новые черновики, если не переопределены в самом посте), тихая отправка и защита контента;
- текстовый или PNG-водяной знак для фото, видео и альбомов.

В карточке черновика фотоальбом можно превратить в слайд-шоу. Кнопка предпросмотра в шаблоне показывает, как пост будет выглядеть в конкретном канале.

### Команда

`/team` показывает команды по каналам. Владелец или участник с правом управления командой создаёт одноразовую пригласительную ссылку и выбирает роль:

| Роль                  | Назначение                                        |
| --------------------- | ------------------------------------------------- |
| owner — владелец      | владелец бота и всех каналов                      |
| admin — администратор | управление каналами, командой и правами           |
| editor — редактор     | создание, редактирование и планирование постов    |
| author — автор        | создание своих черновиков с ограниченными правами |

Фактические действия зависят от отдельных разрешений: создание, планирование, публикация сейчас, редактирование чужих постов, удаление, шаблоны, настройки канала, статистика, реклама, команда и рассылки.

### Реклама, финансы и статистика

В карточке поста кнопка «💰 Реклама» превращает пост в рекламный. Укажите цену, рекламодателя, оплату и при необходимости `erid`. Для канала можно включить обязательную рекламную маркировку и настроить шаблон подписи с юридическим названием, рекламодателем, ИНН и `erid`.

`/advertisers` открывает карточки рекламодателей: реквизиты, контакт, заметки, сделки, оплаченные суммы и долг. `/statistic` показывает месячный отчёт по каналу: подписчиков и рост, обычные и рекламные посты, посты по редакторам, рекламный и дополнительный доход, расходы, прибыль, среднюю цену и стоимость подписчика. Кнопка «📒 Доходы и расходы» внутри отчёта добавляет и удаляет финансовые записи; отдельных команд `/expense` и `/income` в меню бота нет.

Карточка опубликованного поста собирает клики по кнопкам, реакции и, если на сервере настроена служебная MTProto-сессия, просмотры и пересылки через 1, 24 и 48 часов. Для рекламодателя можно открыть отдельный отчёт о размещении. Ежедневную сводку по каналам можно включить в статистике.

### Заявки, приветствия и рассылки

В карточке канала откройте «👥 Заявки и приветствия». Здесь включаются автоматическое одобрение заявок и его задержка. Можно подготовить до пяти приветственных сообщений с разными задержками и кнопкой «▶️ Открыть бота». Первое приветствие нужно отправлять быстро: Telegram даёт боту лишь короткое окно для личного сообщения после заявки.

Подписчики, которые открыли бота по такой кнопке, попадают в базу канала. `/broadcast` создаёт рассылку: отправьте одно сообщение, выберите каналы, затем «🚀 Сейчас» или дату. Во время отправки бот показывает прогресс, позволяет остановить рассылку и в конце сообщает доставку, блокировки и ошибки.

### Интеграции

**AI.** Кнопка «✨ Пост с ИИ» создаёт пост по короткому брифу. В карточке черновика AI может сократить текст или предложить варианты заголовка. Функция видна только когда на сервере настроен ключ LLM; дневной лимит зависит от установки.

**Google Календарь.** Подключение делается отдельно для каждого канала из карточки канала, кнопкой «📅 Google Календарь». Создайте календарь в Google, откройте доступ сервисному аккаунту, адрес которого показывает бот, с правом «Make changes to events», при желании включите публичный доступ для клиентов и отправьте боту ID календаря или его ссылку. Бот сам создаёт и обновляет события «ПОСТ» только на время публикации. Текст поста, канал, рекламодатель и ссылки в событие не попадают. Публичность календаря контролируете вы в Google, а не ссылка в боте.

**Google Sheets.** В разделе «📊 Google Таблицы» отправьте ссылку на таблицу, которой выдали сервисному аккаунту права редактора. Бот поддерживает в таблице вкладку контент-плана для всех каналов или одного выбранного канала. Синхронизация идёт из бота в таблицу; ручные правки таблицы не создают посты.

**Notion.** В разделе «📥 Импорт» подключите внутреннюю интеграцию Notion, отправьте её токен боту и откройте ей доступ к странице. Затем отправьте ссылку на страницу: бот импортирует текст и картинки в заметку. Токен хранится в зашифрованном виде.

**Архив Telegram.** В том же разделе отправьте `result.json` экспорта чата из Telegram Desktop в формате JSON без медиа. Бот импортирует подходящие сообщения в заметки и сообщит число дублей, пустых сообщений и проблем, которые нужно исправить перед публикацией.

### Язык и помощь

`/lang` выбирает русский, английский или автоматический язык Telegram. `/help` показывает краткую инструкцию, а на hosted-установке также может показывать кнопки поддержки и канала новостей, если их настроил владелец сервера.

### Команды бота

| Команда        | Описание              |
| -------------- | --------------------- |
| `/start`       | Главное меню          |
| `/newpost`     | Новый пост            |
| `/schedule`    | Контент-план          |
| `/slots`       | Слоты                 |
| `/notes`       | Заметки               |
| `/channels`    | Каналы                |
| `/addchannel`  | Подключить канал      |
| `/addgroup`    | Подключить группу     |
| `/team`        | Команда               |
| `/settings`    | Настройки             |
| `/statistic`   | Статистика            |
| `/advertisers` | Рекламодатели         |
| `/broadcast`   | Рассылка              |
| `/updatebot`   | Обновить токен бота   |
| `/lang`        | Язык / Language       |
| `/help`        | Помощь                |
| `/cancel`      | Отменить текущий ввод |
| `/admin`       | Админка               |

## English

### Getting started

**Hosted service.** On the owner's hosted instance, open [@vechkasov_post_bot](https://t.me/vechkasov_post_bot) and send `/start`. The hosted instance is free, has no channel limits and has no payments. Tap “🤖 Create bot” to let Telegram create a managed bot for you, or create one in @BotFather and choose “🔑 Paste token”. After the connection succeeds, open **your own bot** and press “Start”: all posting work happens there, not in the service bot.

**Self-hosted instance.** Open the bot of your installation and send `/start`. If the admin list is empty and you are the first user, you claim the instance. If admins are already configured, only they and channel team members have access.

One bot belongs to one owner and that owner's channel teams. Do not connect the same token to two services: the newest webhook replaces the previous one.

### Navigation and cancelling

Root screens include “🏠 Main menu”; deeper screens include “⬅️ Back”. Every prompt where the bot waits for input has a “✖️ Cancel” button.

`/cancel`, any other bot command or the “🏠 Main menu” button closes the active input dialog immediately. The “✖️ Cancel” button does the same. Partially entered data is not saved.

### Connecting a channel, group or forum

1. In your own bot send `/addchannel` for a channel or `/addgroup` for a group or forum.
2. Tap the chat picker. Telegram asks you to add the bot as an administrator.
3. Wait for the connected message and open the channel card through `/channels`.

The rights the service asks Telegram to pre-fill:

| Chat           | Bot rights                                                  |
| -------------- | ----------------------------------------------------------- |
| Channel        | post messages, edit messages, delete messages, invite users |
| Group or forum | delete messages, pin messages, invite users                 |

Welcome messages additionally need the right to send welcome messages. If a right is missing, the channel card shows a warning and “🔄 Check rights” reads the rights again. In a channel, pinning needs the edit right; in a group it needs the pin right. Join-request approval needs the invite-users right.

### Creating and scheduling a post

1. Send `/newpost`, or simply send the bot text, a photo, video, document, audio or an album. Forwarding an existing message also works.
2. The bot saves draft `/post<N>`. Choose the destination with “Choose channel”.
3. Choose “Publish now”, “Schedule” or “Next free slot”.
4. Tapping “Schedule” (or rescheduling from a post card) opens the button time picker:
   - the header shows day occupancy — how many posts are already scheduled on the chosen day and their times;
   - a three-day strip with navigation arrows and an expandable monthly calendar (“🗓 Show calendar”);
   - a 4×6 hour grid (past or unavailable slots marked `•`) and a 5-minute grid (`00`–`55`);
   - a confirmation screen showing the channel, relative time, active pin/delete settings, and “Yes, schedule” / “Make changes” buttons.
     “⌨️ Enter manually” still accepts text formats such as `26.11 11:00`, `tomorrow 9:00`, `in 2 hours` or `+30m` in the channel's time zone.
5. Open `/schedule` for the next 14 days of the content plan, post cards, rescheduling, cancellation and batch editing of selected posts.

The weekly slot grid lives in the “🕘 Slots” main-menu section or behind `/slots`. Examples: `mon-fri 09:00 18:00`, `daily 12:00`, `sat 11:00 ad`. The word `ad` marks advertising slots. A draft can take the next free slot within four weeks.

Post text can be up to 4096 characters, a media caption up to 1024, and an album can contain 2–10 items. The bot validates this before scheduling. For long posts it offers an image above the text, a rich message, manual shortening or AI shortening when the server has AI enabled.

### Publishing, pinning and deletion

The draft menu, post cards (draft, scheduled, published) and post settings show the current values directly on the buttons: for example, “📌 Don't pin”, “Pin for 2 h”, “Pinned forever”, “⏳ Don't delete” or “Delete after 24 h”. Silent delivery, content protection and, in a forum, the topic are configured here too.

Tapping the pin button opens a dedicated screen with “Pin forever”, “Don't pin”, 16 quick duration presets from 1 h to 10 d, and “⌨️ Enter manually”. Picking a duration turns pinning on and automatically unpins the post after that time.

Tapping the delete button opens the auto-delete screen with 16 quick presets from 1 h to 10 d, “Don't delete”, and “⌨️ Enter manually”. Telegram lets a bot delete messages only within 48 hours after they were sent. Automatic deletion therefore runs no later than 47 hours 50 minutes after publishing. For a later time, or when deletion is no longer possible, the bot reminds the editor with “✅ Deleted manually” and “⏰ Remind me tomorrow” buttons.

Use “🔁 Repeat” on the original post card for recurring publication: daily, every few hours or days, or on chosen weekdays, with an end date or a run-count limit. Cancelling the original repeat stops future child posts.

### Templates, buttons and media

Open a channel through `/channels` and choose “🎨 Template”. Regular and advertising posts have separate profiles. A template can contain:

- a formatted signature;
- URL buttons and a comments button;
- reaction buttons with counters;
- hidden continuation: short answers open in a popup, long ones in a private chat with the bot;
- a quiz with the correct answer, explanation and answer statistics;
- default pinning, unpinning, deletion (using the same preset screens; populated on new drafts unless overridden on the draft), silent and protected-post settings;
- a text or PNG watermark for photos, videos and albums.

A photo album can be turned into a slideshow video from the draft card. The template preview shows how a post will look in that channel.

### Team

`/team` shows channel teams. The owner or a member with the team permission creates a single-use invite link and chooses a role:

| Role   | Purpose                                       |
| ------ | --------------------------------------------- |
| owner  | owner of the bot and all channels             |
| admin  | channel, team and rights management           |
| editor | creating, editing and scheduling posts        |
| author | creating their own drafts with limited rights |

Actual access is controlled by separate permissions: create, schedule, publish now, edit others' posts, delete, templates, channel settings, statistics, ads, team and broadcasts.

### Advertising, finance and statistics

The “💰 Ad” button on a post card marks the post as advertising. Enter the price, advertiser, payment state and, when required, the `erid` marking token. A channel can require ad marking and use a label template with the legal name, advertiser, INN and `erid`.

`/advertisers` opens advertiser cards: legal details, contact, notes, deals, paid amounts and outstanding debt. `/statistic` shows the monthly channel report: subscribers and growth, regular and advertising posts, posts by editor, ad and extra income, expenses, profit, average price and cost per subscriber. Use “📒 Income and expenses” inside the report to add or delete finance entries; `/expense` and `/income` are not separate bot-menu commands.

A published post card collects button clicks, reactions and, when the server has the optional MTProto service session configured, views and forwards after 1, 24 and 48 hours. An advertiser report is available for a placement. A daily channel summary can be enabled in statistics.

### Join requests, welcomes and broadcasts

Open “👥 Join requests & welcomes” from the channel card. You can enable automatic join-request approval and choose its delay. Up to five welcome messages can be prepared with different delays and an “▶️ Open the bot” button. Send the first welcome quickly: Telegram gives the bot only a short window for a private message after the request.

Subscribers who open the bot through that button join the channel's subscriber base. `/broadcast` creates a broadcast: send one message, choose channels, then choose “Now” or enter a date. During sending the bot shows progress, can stop the broadcast, and reports delivered, blocked, unreachable and failed recipients at the end.

### Integrations

**AI.** “✨ AI post” creates a post from a short brief. In a draft card AI can shorten the text or suggest headline variants. The feature is visible only when the server has an LLM key; the daily limit depends on the installation.

**Google Calendar.** Connect it per channel from the channel card with “📅 Google Calendar”. Create a Google Calendar, share it with the service-account email shown by the bot using “Make changes to events”, optionally make the calendar public for clients, and send the bot the calendar ID or link. The bot creates and updates “POST” events at publication times only. Post text, channel details, advertisers and links are not written to the event. Public visibility is controlled by you in Google.

**Google Sheets.** In “📊 Google Sheets”, send a spreadsheet link after sharing the spreadsheet with the service account as an editor. The bot maintains a content-plan tab for all channels or one selected channel. Sync is one-way from the bot to the sheet; manual spreadsheet edits do not create posts.

**Notion.** In “📥 Import”, create an internal Notion integration, send its token to the bot and connect the integration to the page. Then send the page link: the bot imports text and images into a note. The token is stored encrypted.

**Telegram archive.** In the same section, send the `result.json` file of a Telegram Desktop chat export in JSON format without media. The bot imports suitable messages into notes and reports duplicates, empty messages and issues that need fixing before publication.

### Language and help

`/lang` chooses Russian, English or the automatic Telegram language. `/help` shows a short guide and, when configured by the instance owner, support and service-news buttons.

### Bot commands

| Command        | Description          |
| -------------- | -------------------- |
| `/start`       | Main menu            |
| `/newpost`     | New post             |
| `/schedule`    | Content plan         |
| `/slots`       | Slots                |
| `/notes`       | Notes                |
| `/channels`    | Channels             |
| `/addchannel`  | Connect a channel    |
| `/addgroup`    | Connect a group      |
| `/team`        | Team                 |
| `/settings`    | Settings             |
| `/statistic`   | Statistics           |
| `/advertisers` | Advertisers          |
| `/broadcast`   | Broadcast            |
| `/updatebot`   | Update the bot token |
| `/lang`        | Language / Язык      |
| `/help`        | Help                 |
| `/cancel`      | Cancel current input |
| `/admin`       | Admin                |

## See Also

- [Self-hosting](self-hosting.md) — install and operate your own instance
- [Development](development.md) — configuration and architecture for contributors
- [README](../README.md) — project overview and quick start
