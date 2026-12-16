# Prices on the website

Not served on eleviq.solutions (Jekyll skips folders that start with `_`), but readable by anyone on GitHub: the repo is public.

`_data/prices.json` is the only place where website prices live. The master price list is
`~/Documents/Consulting/consulting-methodology/price-list.md`. This file holds only its
**public** part: only offers that are shown on the website. This repo is public, so don't mention unpublished offers or prices here.

## Change a price

1. Edit the price in `_data/prices.json` (and in `price-list.md`).
2. Run from the repo root:
   ```bash
   node _tools/build-prices.mjs
   ```
   This also updates ElevIQ's journey instance in the sibling repository
   `~/Code/ai-journeys-navigator` (`instances/eleviq/`: a copy of `prices.json` and the journey definitions).
3. Test and deploy the journeys (https://journeys.eleviq.solutions):
   ```bash
   cd ~/Code/ai-journeys-navigator && INSTANCE=eleviq npm run deploy
   ```
   The Worker reads its copy of `prices.json` when it is built, so the quote service keeps the old prices until it is deployed again.
4. Push the site, and commit the changes in `ai-journeys-navigator` too.

## Add a new public offer

1. Add an entry to `offers` in `prices.json`:
   - `id`: lowercase with hyphens, e.g. `new-offer`. It becomes the page anchor, the JSON-LD id and the quote service option.
   - `service`: the page it belongs to (`ai-agent-readiness`, `ai-customer-journey-design` or `agentic-web-monetization`).
   - `name` and `summary` in `en` and `fr`.
   - `price` (a number, 0 = free), `from` (true for a "from" price), `unit` (`once` or `month`), optional `minimum_months`.
   - `estimate`: true if the quote service should price it. Only allowed for paid one-off offers. An offer with a setup fee plus a monthly fee would need a code change in `ai-journeys-navigator/instances/eleviq/pricing.ts` first.
2. On **both** language pages of that service, write the card or line by hand and give it the anchor and a price marker:
   ```html
   <div class="offering-card" id="new-offer">
     <h3>…</h3>
     <p>…</p>
     <p class="price"><!-- price:new-offer --><!-- /price:new-offer --></p>
   </div>
   ```
   Leave the marker empty: the script fills it ("€99 excl. VAT", "à partir de 490 € HT", …).
3. Run the steps under "Change a price".

To remove an offer, delete its entry and its card or line on both pages, then run the same steps.

## Offers shown on several service pages

An offer belongs to one service, but another service can show it too: list its id under that service's `shows` (implementation is owned by `ai-agent-readiness` and shown on `ai-customer-journey-design`). Both services' pages then need its anchor and price marker; its JSON-LD offer and its link in the journeys point to the owning service's page.

## What the script writes (never edit these by hand)

| File | Generated part |
|--|--|
| `services/*.html`, `fr/services/*.html` | the `Service` JSON-LD between `<!-- prices:jsonld -->` markers; each price between `<!-- price:<id> -->` markers |
| `index.html`, `fr/index.html` | the list of services between `<!-- prices:catalog -->` markers |
| `ai-journeys-navigator/instances/eleviq/prices.json` | a copy of `_data/prices.json` |
| `ai-journeys-navigator/instances/eleviq/definitions/price-estimate.json` | the `options` and `preferred_option` lists |
| `ai-journeys-navigator/instances/eleviq/definitions/site-visit.json` | the `services` list |
| `llms.txt` | the "List prices" section |

All other text on the pages (card descriptions, FAQ, "quoted from the site report…") is hand-written. If it mentions an offer by name, update it yourself.

## Safety checks

- `node _tools/build-prices.mjs --check` changes nothing and fails if any generated part is out of date.
- The script writes nothing if a page is missing a price marker or an anchor for one of its offers, or has a marker for an unknown offer.
- The worker refuses to start if its journey definitions and `prices.json` disagree, and `npm test` checks the same.

## Why prices must be visible

Google requires structured data to match what the page shows, and AI agents quote visible text most reliably. So a price goes into the JSON-LD only if it is also shown on the page, and the script makes sure it always is.

# Google reviews on the home page

`_data/reviews.json` holds the reviews shown in "What clients say" on `index.html` and `fr/index.html`, between `<!-- reviews:begin -->` and `<!-- reviews:end -->`. Never edit that part of the pages by hand: run `node _tools/update-reviews.mjs`.

The pages show the newest `settings.show` reviews that have a text (cut at `max_chars`), rounded down to an even number because the cards sit two to a row (3 reviews → 2 cards), with the average rating and the count of all reviews. Reviews are not filtered by rating. While there are fewer than `min_count` reviews, the section is not shown at all. Reviewers appear as first name and initial only (see the privacy page). There is deliberately no `AggregateRating` structured data: Google does not accept ratings a business publishes about itself.

## Update

```bash
node _tools/update-reviews.mjs --dry-run   # what is new on Google; writes nothing
node _tools/update-reviews.mjs             # update reviews.json and both home pages
node _tools/update-reviews.mjs --check     # no network; fails if a page is out of date
```

A sync mirrors Google: new and edited reviews come in, reviews deleted on Google go away. If the fetch fails, nothing is written.

Without API access, add reviews by hand (copy them from Google), and remove them by id:

```bash
node _tools/update-reviews.mjs --add --author "Marie Dupont" --rating 5 --date 2026-11-20 --text "…"
node _tools/update-reviews.mjs --remove manual-2026-11-20-marie-dupont
```

Once the API works, the first sync that returns reviews drops every review entered by hand (Google's list is complete) and lists what it dropped.

`settings` and `links` are edited by hand; run `--render` afterwards. `links.write_review` is empty until you add `https://search.google.com/local/writereview?placeid=<your Place ID>` (find the Place ID with Google's Place ID Finder); then a "Leave a review" link appears.

## One-time setup of the Google Business Profile API

Credentials stay outside this public repo, in `~/.config/eleviq/google-reviews.json` (readable only by you).

1. In Google Cloud Console, create a project and **request Business Profile API access** for it (Google's "Prerequisites" page for the Business Profile APIs links the form; the profile has to be verified). Until Google approves it, the APIs have a quota of 0 and every call fails.
2. Enable *My Business Account Management API*, *My Business Business Information API* and *Google My Business API*.
3. OAuth consent screen: type External, add yourself as a user, then **publish the app** ("In production"). In "Testing" mode Google expires the sign-in after 7 days. For an app only you use, no verification is needed: just click through the "unverified app" warning.
4. Credentials → Create OAuth client ID → type **Desktop app**. Put its id and secret in the config file:
   ```json
   { "client_id": "….apps.googleusercontent.com", "client_secret": "…" }
   ```
   Or save the JSON file the console offers to download there as is (it has an `"installed"` key). Then `chmod 600` the file.
5. Sign in with the Google account that manages the business, then find the location:
   ```bash
   node _tools/update-reviews.mjs --auth
   node _tools/update-reviews.mjs --locations
   ```
6. `node _tools/update-reviews.mjs --dry-run`, then without `--dry-run`.

# Articles from the LinkedIn newsletter

`_data/news.json` holds the editions of the newsletter "Designing the Agentic Web". `_tools/update-news.mjs` writes from it:

| File | Generated part |
|--|--|
| `articles/index.html`, `articles/page-N.html`, and the same under `fr/` | the whole page: `settings.per_page` articles each (title, date, intro, link), newest first, with `Blog` structured data |
| `index.html`, `fr/index.html` | the newest `settings.home` titles, between `<!-- articles:begin -->` markers |
| `llms.txt` | the "Articles" section (newest `settings.llms`, with intros) |
| `sitemap.xml` | one entry per articles page |
| `images/articles/<id>.jpg` | each article's cover, downloaded once from the newsletter page (800px wide), so visitors load nothing from LinkedIn |

Never edit these by hand: change `news.json` and run `node _tools/update-news.mjs --render`.

## After publishing an edition

```bash
node _tools/update-news.mjs --dry-run   # what is new on LinkedIn; writes nothing
node _tools/update-news.mjs             # add it and update all pages
node _tools/update-news.mjs --intro <id> --text "…"
```

The script reads the public newsletter page (it lists the latest 5 editions) as `eleviq-site-updater`. It cannot read the articles themselves, because LinkedIn refuses scripts there, so a new edition comes in without an intro, and the script prints the `--intro` command to run. The intro is the article's italic intro, or else its first paragraph. The id is the last part of the article URL.

If LinkedIn stops serving the newsletter page, the script changes nothing and says so. Then add the edition by hand:

```bash
node _tools/update-news.mjs --add --url https://www.linkedin.com/pulse/<id> --title "…" --date YYYY-MM-DD --text "intro"
node _tools/update-news.mjs --remove <id>
```

`node _tools/update-news.mjs --check` changes nothing and fails if a generated file is out of date.

# Announcement bar on the home pages

`_data/announcements.json` holds short announcements shown in a "News" strip at the very top of `index.html` and `fr/index.html`, above the header, between `<!-- announcements:begin -->` markers. Each has an `id`, a publication `date` shown in front of the text (defaults to `from`), `from` and `until` dates for when it is shown (both included), a `text` in `en` and `fr`, and optionally a `link` per language (relative to the home page, e.g. `booking/`) with its label in `link_text` (default "Learn more" / "En savoir plus"). `settings.interval_seconds` sets how long each one shows when several rotate. The latest newsletter edition (from `news.json`) is added automatically for `settings.latest_article_days` days after its date (0 turns it off); `update-news.mjs` refreshes the bar when it adds an edition. Announcements show newest first, at most `settings.max_shown` (4) at a time: older current ones are left out until a newer one ends, and the script lists them.

```bash
node _tools/update-announcements.mjs           # write the bar for today
node _tools/update-announcements.mjs --check   # fails if the pages don't match today's announcements
```

- With no current announcement, the bar is not in the page at all.
- The text is in the HTML, so search engines and AI assistants read it. `/announcements.js` only rotates several announcements for people (with a pause button; not for visitors who ask their system to reduce motion) and hides an announcement whose `until` date has passed.
- The site is static: run the script after editing the file, on the start date of a future announcement (it isn't in the page before), and after one ends (to take it out of the HTML; visitors already don't see it).
- Prices are generated elsewhere: don't put a price in an announcement.

# Sitemap dates

`_tools/update-lastmod.mjs` keeps the `<lastmod>` dates in `sitemap.xml` true. A page's date changes only when its text changes: its title, its meta description and the visible text, without the shared header and footer. Markup, scripts, asset versions and icons don't count. Search engines stop trusting `lastmod` on sites where it moves for nothing. `_data/lastmod.json` stores a fingerprint of each page's text and its date. A page that is new to that file gets the date of the commit that introduced its current text.

`_tools/check-site.mjs --hook` runs it after every Claude Code turn (see below). By hand:

```bash
node _tools/update-lastmod.mjs           # update lastmod.json and sitemap.xml
node _tools/update-lastmod.mjs --check   # fails if a date is out of date
```

The articles entries in `sitemap.xml` are left to `update-news.mjs`. A new page needs its own `<url>` entry in `sitemap.xml`. The tool fills in the date.

# Product feed (ChatGPT Business Hub)

`feeds/openai-product-feed.jsonl` and `feeds/openai-product-feed.csv` are served at https://eleviq.solutions/feeds/ for the ChatGPT Business Hub ([format](https://developers.openai.com/commerce/specs/file-upload/products)). `node _tools/build-prices.mjs` writes them from `_data/product-feed.json` (titles, descriptions, pages, images) and `_data/prices.json` (prices). Each item's `offer` gives its price, and `{price:<offer-id>}` in a description becomes that offer's price (e.g. `490 EUR`). So a price change reaches the feed like every other price. Never edit the feed files by hand. JSONL needs exactly one product per line.

The texts come from `shared/product-feed/build_feed.py` in the consulting-methodology repository. Copy changes made there into `product-feed.json`, with prices as `{price:…}`.

# Site checks

`node _tools/check-site.mjs` checks the whole site and exits 1 on a problem:

- the `--check` of every generator: `version-assets`, `build-prices` (incl. the product feed), `update-news`, `update-announcements`, `update-reviews`, `update-lastmod`;
- the product feed has one product per line, and its URLs and images exist;
- every JSON-LD block parses; every internal link and image exists (pages and `llms.txt`);
- every public page is in `sitemap.xml`, and no `noindex` page is;
- `lang.js` is loaded exactly by the pages with a `.lang-switch` link, and that link has `hreflang`;
- every ElevIQ page's footer links to About, Contact, Privacy, Articles and `llms.txt`;
- the Contact tile of the home pages matches the first tile of `contact.html` (same in French).

`voilo/`, `tools/`, `applications.html` and `privacy_medichecker.html` are not part of the ElevIQ pages: they need no sitemap entry and no footer (`OUTSIDE` in the script).

It also warns when the public offer texts in the consulting-methodology repository (`_data/offer-sync.json`) changed after the last copy to the website. After copying them, run `node _tools/check-site.mjs --mark-offers-synced`.

It runs as a Claude Code Stop hook (`.claude/settings.json`, local only: `.claude/` is not in the repo) with `--hook`. It updates the sitemap dates. It always shows a one-line result in Claude Code (`✅ site checks passed`, or ❌ problems and ⚠️ notes). It also sends a macOS notification when something is wrong or changed. It never changes anything else.

# Daily check

`node _tools/daily-check.mjs` asks whether there is anything new to bring onto the site: new newsletter editions (LinkedIn), new, changed or removed Google reviews, and everything `check-site.mjs` checks. It writes nothing. When something is new or wrong, it sends a macOS notification. Every run adds a line to `~/Library/Logs/eleviq-daily-check.log`.

`node _tools/daily-check.mjs --install` runs it every day at 09:00 as a launchd agent (`~/Library/LaunchAgents/solutions.eleviq.daily-check.plist`). A Mac that is asleep at 9 runs it on waking. `--uninstall` stops it. macOS doesn't let background jobs read `~/Documents`, so the daily run skips the offer-text comparison. The Stop hook does it while Claude works on the site.
