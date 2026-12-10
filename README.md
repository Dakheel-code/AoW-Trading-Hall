# AoW Trading Hall Prices

Buy and sell prices of hero cards in the Trading Hall, shown in two places:

- **Discord bot** (`aow-prices-bot/`) with the `/price` and `/calculator` commands.
- **Web page** (`web/index.html`) with a full table of every hero.

Both read from **your own** Google Sheet published as CSV. The repo ships with no sheet links: add yours before running (see below).

## Sheet layout

| # | Date | Freyja Buy | Freyja Sell | … |
|---|------|-----------|-------------|---|
| 0 | 2026/12/01 | 838 | 387 | … |

- **First column `#`:** the day's position in a 28-day cycle (0–27).
  - Day **0** is the best day to buy.
  - Day **14** is the best day to sell.
- **`Date` column:** `yyyy/MM/dd`, in UTC.
- **Hero columns:** two per hero, `<Name> Buy` and `<Name> Sell`. Any hero added this way shows up automatically.
- **Image sheet (optional):**
  - Two columns: hero name, then image URL.
  - A row named `Hero` holds the default image.

## Publishing the sheet

1. In Google Sheets, open File, then Share, then Publish to web.
2. Pick the sheet, then pick CSV.
3. Copy the link it gives you.

## Running the bot

1. Create an application and a bot at https://discord.com/developers/applications.
2. Invite the bot to your server with the `applications.commands` scope.
3. Run:

```bash
cd aow-prices-bot
cp .env.example .env   # then fill in your values
npm install
npm start
```

The bot registers its commands on startup and needs Node.js 18 or newer.
It runs on any Node host (Railway, Render, …); set the variables in the host's settings.

## Web page

A single HTML file, no build step. The page stays empty until you set them: put your sheet links in `CSV_URL` and `IMAGE_CSV_URL` at the top of the script in `web/index.html`, then deploy it to Netlify (`netlify.toml` is included) or any static host.

## Commands

- **`/price hero:<hero>`**
  - Buy and sell prices for the next four days.
  - The best buy price and the best sell price, and when each comes.
- **`/calculator action:<Buy|Sell> hero:<hero> amount:<number>`**
  - A plan over the best days, at most 5 cards per day.
  - For selling, `amount` is the number of cards.
  - For buying, `amount` is the coins you have.
