analytics-menu-advertisers = 💼 Advertisers
analytics-menu-statistic = 📊 Statistics

analytics-btn-ad = 💰 Ad
analytics-btn-ad-on = 💰 Ad ✅
analytics-btn-paid-yes = 💳 Paid ✅
analytics-btn-paid-no = 💳 Not paid
analytics-btn-deal = ✏️ Deal
analytics-btn-price = 💵 Price
analytics-btn-advertiser = 💼 Advertiser
analytics-btn-erid = 🏷 erid
analytics-btn-label = 👁 Label on/off
analytics-btn-new = ➕ New
analytics-btn-skip = Skip
analytics-btn-clear = Clear
analytics-btn-marking = 🏷 Ad marking
analytics-btn-template = ✏️ Template
analytics-btn-template-reset = Reset template
analytics-btn-adv-name = Name
analytics-btn-adv-legal = Legal name
analytics-btn-adv-inn = INN
analytics-btn-adv-contact = Contact
analytics-btn-adv-notes = Notes
analytics-btn-adv-delete = 🗑 Delete

analytics-card-ad = 💰 Ad: { $price } · { $paid } · { $advertiser }
analytics-paid-yes = paid
analytics-paid-no = not paid
analytics-no-advertiser = no advertiser
analytics-card-erid = erid: { $erid }
analytics-card-erid-missing = ⚠️ No erid; this channel requires ad marking

analytics-ad-ask-price = Enter the price in rubles, for example 8000
analytics-ad-no-price = No price
analytics-ad-price-invalid = Enter a whole number of rubles, for example 16500
analytics-ad-ask-advertiser = Choose the advertiser
analytics-ask-adv-name = Advertiser name (how you will recognise it)
analytics-ask-adv-legal = Legal name for the ad label, for example Romashka LLC
analytics-ask-adv-inn = Tax id (INN, 10 or 12 digits)
analytics-ask-adv-contact = Contact: @username or phone
analytics-ask-adv-notes = Notes about the advertiser
analytics-advertiser-invalid = The name, contact or notes are too long
analytics-inn-invalid = The INN failed the checksum
analytics-ad-ask-erid = The erid token from the ad registry
analytics-ad-erid-invalid = erid must be 4–64 Latin letters and digits
analytics-ad-summary = 💰 Ad in post /post{ $postNo }: { $price } · { $advertiser }. Label: { $label }
analytics-ad-cancelled = Input stopped; saved values are kept
analytics-ad-disable-confirm = Remove the ad mark and delete the deal data?
analytics-erid-required = ⚠️ Post /post{ $postNo } is an ad without erid, but the channel requires marking. Add the erid.

analytics-advertisers-title = Advertisers ({ $count })
analytics-advertisers-empty = No advertisers yet
analytics-advertiser-line = { $name } — { $deals } deals, paid { $paid }, owed { $unpaid }
analytics-advertiser-card = 💼 { $name }
    Legal name: { $legal }
    INN: { $inn }
    Contact: { $contact }
    Notes: { $notes }
    Deals: { $deals } · paid { $paid } · owed { $unpaid }
analytics-advertiser-deal-line = /post{ $postNo } · { $date } · { $price } · { $paidMark }
analytics-advertiser-delete-confirm = Delete the advertiser? Deals stay without it.

analytics-marking-list-title = 🏷 Ad marking
analytics-marking-title = 🏷 Ad marking: { $channel }
analytics-marking-require-on = erid required ✅
analytics-marking-require-off = erid optional
analytics-marking-ask-template = Label template. Allowed: {"{"}legal_name{"}"}, {"{"}advertiser{"}"}, {"{"}inn{"}"}, {"{"}erid{"}"}
analytics-marking-template-invalid = The template has an unknown placeholder or is longer than 300 characters
analytics-marking-preview = Example: { $label }

# Post view statistics (MTProto)
analytics-btn-refresh-stats = 👁 Refresh views
analytics-stats-refreshing = Refreshing stats…
analytics-stats-captured = 👁 /post{ $postNo }: { $views } views, { $forwards } forwards, { $clicks } clicks
analytics-stats-unavailable = views unavailable
