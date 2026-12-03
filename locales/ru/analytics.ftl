analytics-menu-advertisers = 💼 Рекламодатели
analytics-menu-statistic = 📊 Статистика

analytics-btn-ad = 💰 Реклама
analytics-btn-ad-on = 💰 Реклама ✅
analytics-btn-paid-yes = 💳 Оплачено ✅
analytics-btn-paid-no = 💳 Не оплачено
analytics-btn-deal = ✏️ Сделка
analytics-btn-price = 💵 Цена
analytics-btn-advertiser = 💼 Рекламодатель
analytics-btn-erid = 🏷 erid
analytics-btn-label = 👁 Подпись вкл/выкл
analytics-btn-new = ➕ Новый
analytics-btn-skip = Пропустить
analytics-btn-clear = Очистить
analytics-btn-marking = 🏷 Маркировка
analytics-btn-template = ✏️ Шаблон
analytics-btn-template-reset = Сбросить шаблон
analytics-btn-adv-name = Название
analytics-btn-adv-legal = Юрлицо
analytics-btn-adv-inn = ИНН
analytics-btn-adv-contact = Контакт
analytics-btn-adv-notes = Заметки
analytics-btn-adv-delete = 🗑 Удалить

analytics-card-ad = 💰 Реклама: { $price } · { $paid } · { $advertiser }
analytics-paid-yes = оплачено
analytics-paid-no = не оплачено
analytics-no-advertiser = без рекламодателя
analytics-card-erid = erid: { $erid }
analytics-card-erid-missing = ⚠️ Нет erid — канал требует маркировку

analytics-ad-ask-price = Введите цену в рублях, например 8000
analytics-ad-no-price = Без цены
analytics-ad-price-invalid = Нужно целое число рублей, например 16500
analytics-ad-ask-advertiser = Выберите рекламодателя
analytics-ask-adv-name = Название рекламодателя (как вы его узнаете)
analytics-ask-adv-legal = Юридическое название для маркировки, например ООО «Ромашка»
analytics-ask-adv-inn = ИНН (10 или 12 цифр)
analytics-ask-adv-contact = Контакт: @username или телефон
analytics-ask-adv-notes = Заметки о рекламодателе
analytics-advertiser-invalid = Название, контакт или заметки слишком длинные
analytics-inn-invalid = ИНН не прошёл проверку контрольной суммы
analytics-ad-ask-erid = Токен erid из ОРД
analytics-ad-erid-invalid = erid — от 4 до 64 латинских букв и цифр
analytics-ad-summary = 💰 Реклама в посте /post{ $postNo }: { $price } · { $advertiser }. Подпись: { $label }
analytics-ad-cancelled = Ввод остановлен, сохранённое не потеряно
analytics-ad-disable-confirm = Снять отметку «реклама» и удалить данные сделки?
analytics-erid-required = ⚠️ Пост /post{ $postNo } — реклама без erid, а канал требует маркировку. Добавьте erid.

analytics-advertisers-title = Рекламодатели ({ $count })
analytics-advertisers-empty = Пока нет рекламодателей
analytics-advertiser-line = { $name } — сделок { $deals }, оплачено { $paid }, долг { $unpaid }
analytics-advertiser-card = 💼 { $name }
    Юрлицо: { $legal }
    ИНН: { $inn }
    Контакт: { $contact }
    Заметки: { $notes }
    Сделок: { $deals } · оплачено { $paid } · долг { $unpaid }
analytics-advertiser-deal-line = /post{ $postNo } · { $date } · { $price } · { $paidMark }
analytics-advertiser-delete-confirm = Удалить рекламодателя? Сделки останутся без него.

analytics-marking-list-title = 🏷 Маркировка рекламы
analytics-marking-title = 🏷 Маркировка: { $channel }
analytics-marking-require-on = erid обязателен ✅
analytics-marking-require-off = erid не обязателен
analytics-marking-ask-template = Шаблон подписи. Можно: {"{"}legal_name{"}"}, {"{"}advertiser{"}"}, {"{"}inn{"}"}, {"{"}erid{"}"}
analytics-marking-template-invalid = В шаблоне неизвестная подстановка или он длиннее 300 символов
analytics-marking-preview = Пример: { $label }

# Post view statistics (MTProto)
analytics-btn-refresh-stats = 👁 Обновить просмотры
analytics-stats-refreshing = Обновляю статистику…
analytics-stats-captured = 👁 /post{ $postNo }: { $views } просмотров, { $forwards } пересылок, { $clicks } переходов
analytics-stats-unavailable = просмотры недоступны

# Monthly reports, finance and daily summaries
analytics-choose-channel = Выберите канал
analytics-no-channels = Нет каналов, где у вас есть доступ к статистике
analytics-month-out-of-range = Этот месяц недоступен
analytics-report = 📊 { $channel } — { $month }
    👥 Подписчики: { $members } ({ $growth })
    📝 Посты: { $total } — обычные { $regular }, рекламные { $ad }
    ✍️ По редакторам:
    { $editors }
    💰 Доход с рекламы: { $adIncome }
    💵 Средний чек: { $avgPrice }
    ➕ Доп. доход: { $extraIncome }
    ➖ Расходы: { $expenses }
    📈 Чистая прибыль: { $profit }
    🎯 Стоимость подписчика: { $costPerSubscriber }
    ⏳ Не оплачено: { $unpaid } ({ $unpaidCount })
analytics-editor-line = • { $name } — { $count }
analytics-btn-entries = 📒 Доходы и расходы
analytics-btn-summary-on = 🔔 Сводка: вкл
analytics-btn-summary-off = 🔕 Сводка: выкл
analytics-summary-enabled = Ежедневная сводка включена (9:00)
analytics-summary-disabled = Сводка выключена

analytics-finance-ask = Пришлите сумму и комментарий, например: 5000 закупка рекламы
analytics-finance-invalid = Не понял сумму. Пример: 5000 закупка рекламы
analytics-finance-choose-category = Категория?
analytics-category-ads = Закупка рекламы
analytics-category-content = Контент и авторы
analytics-category-tools = Сервисы
analytics-category-other = Другое
analytics-category-ads_outside = Реклама вне бота
analytics-category-services = Услуги
analytics-category-donations = Донаты
analytics-finance-saved = ✅ { $kind } #{ $number }: { $amount } · { $category } · { $channel }
analytics-kind-income = Доход
analytics-kind-expense = Расход
analytics-entries-title = 📒 { $month }: доходы и расходы
analytics-entries-empty = Записей нет
analytics-entry-line = #{ $number } · { $date } · { $sign }{ $amount } · { $category }
analytics-btn-entry-delete = 🗑 #{ $number }
analytics-entry-delete-confirm = Удалить запись #{ $number }?
analytics-entry-deleted = Удалено

analytics-btn-advertiser-report = 📄 Отчёт рекламодателю
analytics-btn-advertiser-report-post = 📄 Отчёт рекламодателю #{ $postNo }
analytics-advertiser-report = 📄 Отчёт о размещении
    Канал: { $channel }
    Пост: { $link }
    Опубликован: { $publishedAt }
    👁 Просмотры: 1 ч — { $v1 }, 24 ч — { $v24 }, 48 ч — { $v48 }
    🔗 Переходы: { $clicks }
    { $buttons }
    ❤️ Реакции: { $reactions }
    👥 Подписчиков: { $members }
analytics-advertiser-button-line = • { $text } — { $clicks }
analytics-report-views-note = Просмотры недоступны: на сервере не подключён сервисный аккаунт

analytics-daily-summary = ☀️ Сводка на { $date }
    { $channels }
analytics-summary-line = 📢 { $title }: 👥 { $members } ({ $delta }) · вчера опубликовано { $published } · сегодня в плане { $scheduled } · права { $rights }
analytics-rights-ok = ✅
analytics-rights-missing = ⚠️ нет: { $actions }
analytics-marking-sample-legal-name = ООО «Ромашка»
analytics-marking-sample-advertiser-name = Ромашка
