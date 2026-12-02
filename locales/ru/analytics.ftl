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
