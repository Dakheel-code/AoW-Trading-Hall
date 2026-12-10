require('dotenv').config();

const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const { DateTime } = require('luxon');
const fs = require('fs');

const DISCORD_TOKEN = process.env.DISCORD_TOKEN;
const DISCORD_APP_ID = process.env.DISCORD_APP_ID;
const CSV_URL = process.env.CSV_URL;
const IMAGE_CSV_URL = process.env.IMAGE_CSV_URL;
const DEFAULT_HERO_IMAGE = 'https://i.postimg.cc/N0RRJWd8/hero-icon.webp';

if (!DISCORD_TOKEN || !DISCORD_APP_ID || !CSV_URL) {
  console.error('Missing env vars. Check .env (DISCORD_TOKEN, DISCORD_APP_ID, CSV_URL).');
  process.exit(1);
}

// --------------------- CSV fetch + cache ---------------------
let cache = { at: 0, text: null };
let imageCache = { at: 0, data: null };
const CACHE_MS = 60 * 1000;

async function fetchCsvText() {
  const now = Date.now();
  if (cache.text && (now - cache.at) < CACHE_MS) return cache.text;

  const res = await fetch(CSV_URL);
  if (!res.ok) throw new Error(`CSV fetch failed: ${res.status} ${res.statusText}`);
  const text = await res.text();

  cache = { at: now, text };
  return text;
}

// --------------------- Minimal CSV parser (handles quotes) ---------------------
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];

    if (c === '"' && inQuotes && n === '"') {
      cell += '"';
      i++;
      continue;
    }

    if (c === '"') {
      inQuotes = !inQuotes;
      continue;
    }

    if (!inQuotes && c === ',') {
      row.push(cell);
      cell = '';
      continue;
    }

    if (!inQuotes && (c === '\n' || c === '\r')) {
      if (c === '\r' && n === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      continue;
    }

    cell += c;
  }

  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter(r => r.some(x => String(x).trim() !== ''));
}

// --------------------- Helpers ---------------------
function normHero(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function formatDateYYYYMMDD_Slash(d) {
  return d.toFormat('yyyy/MM/dd');
}

function toNumber(v) {
  const x = String(v ?? '').trim();
  if (!x) return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}

function buildHeaderMap(headerRow) {
  const map = new Map(); // hero -> {buyCol, sellCol}
  for (let i = 0; i < headerRow.length; i++) {
    const cell = String(headerRow[i] ?? '').trim();
    if (!cell) continue;

    const m = cell.match(/^(.*)\s+(Buy|Sell)$/i);
    if (!m) continue;

    const hero = normHero(m[1]);
    const typ = m[2].toLowerCase();

    if (!map.has(hero)) map.set(hero, { buyCol: null, sellCol: null });
    const obj = map.get(hero);

    if (typ === 'buy') obj.buyCol = i;
    if (typ === 'sell') obj.sellCol = i;
  }
  return map;
}

async function resolveImageUrl(url, fallback) {
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'follow' });
    if (res.ok) return res.url || url;
    return fallback || url;
  } catch {
    return fallback || url;
  }
}

async function fetchHeroImages() {
  if (!IMAGE_CSV_URL) return {};
  const now = Date.now();
  if (imageCache.data && (now - imageCache.at) < CACHE_MS) return imageCache.data;

  try {
    const res = await fetch(IMAGE_CSV_URL);
    if (!res.ok) return imageCache.data || {};
    const text = await res.text();
    const rows = parseCsv(text);
    const out = {};
    for (let r = 1; r < rows.length; r++) {
      const name = String(rows[r][0] ?? '').trim();
      const url = String(rows[r][1] ?? '').trim();
      if (name && url) out[normHero(name)] = url;
    }
    imageCache = { at: now, data: out };
    return out;
  } catch {
    return imageCache.data || {};
  }
}

function findRowByDate(rows, dateColIndex, targetDate) {
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const d = String(row?.[dateColIndex] ?? '').trim();
    if (d === targetDate) return row;
  }
  return null;
}

// Format day number: 0=Today, 1=Tomorrow, 2+=X days
function formatDayText(dayNum) {
  if (dayNum === 0) return 'Today';
  if (dayNum === 1) return 'Tomorrow';
  return `in **${dayNum}** days`;
}

// Capitalize first letter of hero name
function capitalizeHero(name) {
  if (!name) return name;
  return name.charAt(0).toUpperCase() + name.slice(1).toLowerCase();
}

// --------------------- Discord setup ---------------------
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const priceCommand = new SlashCommandBuilder()
  .setName('price')
  .setDescription('Get today & tomorrow buy/sell for a hero')
  .addStringOption(opt =>
    opt.setName('hero')
      .setDescription('Hero name (e.g., Freyja)')
      .setRequired(true)
      .setAutocomplete(true)
  );

const calculatorCommand = new SlashCommandBuilder()
  .setName('calculator')
  .setDescription('Calculate best days to buy/sell cards (max 5 cards per day)')
  .addStringOption(opt =>
    opt.setName('action')
      .setDescription('Buy or Sell')
      .setRequired(true)
      .addChoices(
        { name: 'Buy', value: 'buy' },
        { name: 'Sell', value: 'sell' }
      )
  )
  .addStringOption(opt =>
    opt.setName('hero')
      .setDescription('Hero name')
      .setRequired(true)
      .setAutocomplete(true)
  )
  .addIntegerOption(opt =>
    opt.setName('amount')
      .setDescription('For SELL: number of cards to sell. For BUY: coins available.')
      .setRequired(true)
      .setMinValue(1)
  );

async function registerCommands() {
  const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
  await rest.put(Routes.applicationCommands(DISCORD_APP_ID), { body: [priceCommand.toJSON(), calculatorCommand.toJSON()] });
  console.log('✅ Registered /price and /calculator (global).');
}

client.on('ready', () => {
  console.log(`✅ Logged in as ${client.user.tag}`);
});

// Handle autocomplete for hero selection (for both /price and /calculator)
client.on('interactionCreate', async (interaction) => {
  if (interaction.isAutocomplete()) {
    if (interaction.commandName !== 'price' && interaction.commandName !== 'calculator') return;
    
    const focusedValue = interaction.options.getFocused().toLowerCase();
    
    try {
      const csvText = await fetchCsvText();
      const rows = parseCsv(csvText);
      if (!rows.length) return interaction.respond([]);
      
      const header = rows[0];
      const headerMap = buildHeaderMap(header);
      const allHeroes = [...headerMap.keys()];
      
      // Filter heroes based on user input (starts with for better UX)
      // If empty input, show all heroes (up to 25)
      // If typing, filter by startsWith for first letter matching
      const filtered = allHeroes
        .filter(hero => !focusedValue || hero.startsWith(focusedValue))
        .sort() // Sort alphabetically
        .slice(0, 25) // Discord limit: max 25 choices
        .map(hero => ({
          name: hero.charAt(0).toUpperCase() + hero.slice(1), // Capitalize
          value: hero
        }));
      
      await interaction.respond(filtered);
    } catch (err) {
      console.error('Autocomplete error:', err);
      await interaction.respond([]);
    }
    return;
  }

  if (!interaction.isChatInputCommand()) return;
  if (interaction.commandName !== 'price') return;

  const heroInput = interaction.options.getString('hero', true);
  const heroKey = normHero(heroInput);

  await interaction.deferReply();

  try {
    const csvText = await fetchCsvText();
    const rows = parseCsv(csvText);

    if (!rows.length) return interaction.editReply('❌ CSV فاضي أو غير قابل للقراءة.');

    const header = rows[0];
    const dateColIndex = header.findIndex(h => String(h).trim().toLowerCase() === 'date');
    if (dateColIndex === -1) {
      return interaction.editReply('❌ لم يتم العثور على عمود Date. تأكد أن الهيدر يحتوي كلمة Date.');
    }

    const headerMap = buildHeaderMap(header);
    const cols = headerMap.get(heroKey);

    if (!cols || cols.buyCol == null || cols.sellCol == null) {
      return interaction.editReply(`❌ Please select a hero from the list only.`);
    }

    const today = DateTime.now().setZone('UTC').startOf('day');
    const tomorrow = today.plus({ days: 1 });
    const day3 = today.plus({ days: 2 });
    const day4 = today.plus({ days: 3 });

    const todayStr = formatDateYYYYMMDD_Slash(today);
    const tomorrowStr = formatDateYYYYMMDD_Slash(tomorrow);
    const day3Str = formatDateYYYYMMDD_Slash(day3);
    const day4Str = formatDateYYYYMMDD_Slash(day4);

    const todayRow = findRowByDate(rows, dateColIndex, todayStr);
    const tomorrowRow = findRowByDate(rows, dateColIndex, tomorrowStr);
    const day3Row = findRowByDate(rows, dateColIndex, day3Str);
    const day4Row = findRowByDate(rows, dateColIndex, day4Str);

    if (!todayRow && !tomorrowRow) {
      return interaction.editReply(`❌ لا يوجد بيانات لليوم (${todayStr}) أو بكرة (${tomorrowStr}).`);
    }

    const todayBuy = todayRow ? toNumber(todayRow[cols.buyCol]) : null;
    const todaySell = todayRow ? toNumber(todayRow[cols.sellCol]) : null;
    const tomoBuy = tomorrowRow ? toNumber(tomorrowRow[cols.buyCol]) : null;
    const tomoSell = tomorrowRow ? toNumber(tomorrowRow[cols.sellCol]) : null;
    const day3Buy = day3Row ? toNumber(day3Row[cols.buyCol]) : null;
    const day3Sell = day3Row ? toNumber(day3Row[cols.sellCol]) : null;
    const day4Buy = day4Row ? toNumber(day4Row[cols.buyCol]) : null;
    const day4Sell = day4Row ? toNumber(day4Row[cols.sellCol]) : null;

    const day3Name = day3.toFormat('EEEE');
    const day4Name = day4.toFormat('EEEE');

    const images = await fetchHeroImages();
    const defaultImg = images['hero'] || DEFAULT_HERO_IMAGE;
    const imgRaw = images[heroKey] || defaultImg;
    const img = await resolveImageUrl(imgRaw, defaultImg);

    // Generate recommendations: show best price and days until best day
    // Cycle is 0-27 (28 days total)
    // Best Buy when column A = 0, Best Sell when column A = 14
    const recommendations = [];
    const CYCLE_LENGTH = 28;
    const BEST_BUY_TARGET = 0;
    const BEST_SELL_TARGET = 14;
    
    // Find column A index (first column, index 0)
    const colAIndex = 0;
    
    // Get today's column A value
    const todayColA = todayRow ? toNumber(todayRow[colAIndex]) : null;
    
    if (todayColA != null) {
      // Calculate days until best buy (target = 0)
      let daysUntilBestBuy = (BEST_BUY_TARGET - todayColA + CYCLE_LENGTH) % CYCLE_LENGTH;
      if (daysUntilBestBuy === 0) daysUntilBestBuy = 0; // Today is best
      
      // Calculate days until best sell (target = 14)
      let daysUntilBestSell = (BEST_SELL_TARGET - todayColA + CYCLE_LENGTH) % CYCLE_LENGTH;
      if (daysUntilBestSell === 0) daysUntilBestSell = 0; // Today is best
      
      // Get best buy price (from the row where colA = 0, which is daysUntilBestBuy days from now)
      const bestBuyDate = today.plus({ days: daysUntilBestBuy });
      const bestBuyDateStr = formatDateYYYYMMDD_Slash(bestBuyDate);
      const bestBuyRow = findRowByDate(rows, dateColIndex, bestBuyDateStr);
      const bestBuyPrice = bestBuyRow ? toNumber(bestBuyRow[cols.buyCol]) : null;
      
      // Get best sell price (from the row where colA = 14, which is daysUntilBestSell days from now)
      // If future date not in sheet, search for last row where colA = 14
      const bestSellDate = today.plus({ days: daysUntilBestSell });
      const bestSellDateStr = formatDateYYYYMMDD_Slash(bestSellDate);
      let bestSellRow = findRowByDate(rows, dateColIndex, bestSellDateStr);
      let bestSellPrice = bestSellRow ? toNumber(bestSellRow[cols.sellCol]) : null;
      
      // If best sell price not found, find last row where colA = 14 (from past data)
      if (bestSellPrice == null) {
        for (let r = rows.length - 1; r >= 1; r--) {
          const row = rows[r];
          const colAVal = toNumber(row[colAIndex]);
          if (colAVal === BEST_SELL_TARGET) {
            bestSellPrice = toNumber(row[cols.sellCol]);
            if (bestSellPrice != null) break;
          }
        }
      }
      
      // Same for buy - if not found, search past data
      let finalBuyPrice = bestBuyPrice;
      if (finalBuyPrice == null) {
        for (let r = rows.length - 1; r >= 1; r--) {
          const row = rows[r];
          const colAVal = toNumber(row[colAIndex]);
          if (colAVal === BEST_BUY_TARGET) {
            finalBuyPrice = toNumber(row[cols.buyCol]);
            if (finalBuyPrice != null) break;
          }
        }
      }
      
      // Buy recommendation
      if (finalBuyPrice != null) {
        recommendations.push(`💰 Best buy price: **${finalBuyPrice}** ${formatDayText(daysUntilBestBuy)}`);
      } else {
        recommendations.push(`💰 Best buy: ${formatDayText(daysUntilBestBuy)}`);
      }
      
      // Sell recommendation
      if (bestSellPrice != null) {
        recommendations.push(`💵 Best sell price: **${bestSellPrice}** ${formatDayText(daysUntilBestSell)}`);
      } else {
        recommendations.push(`💵 Best sell: ${formatDayText(daysUntilBestSell)}`);
      }
    }

    const description = [
      `**Today** - Buy: **${todayBuy ?? '—'}**, Sell: **${todaySell ?? '—'}**`,
      `**Tomorrow** - Buy: **${tomoBuy ?? '—'}**, Sell: **${tomoSell ?? '—'}**`,
      `**${day3Name}** - Buy: **${day3Buy ?? '—'}**, Sell: **${day3Sell ?? '—'}**`,
      `**${day4Name}** - Buy: **${day4Buy ?? '—'}**, Sell: **${day4Sell ?? '—'}**`,
      '',
      ...recommendations
    ].join('\n');

    const embed = new EmbedBuilder()
      .setTitle(capitalizeHero(heroInput.trim()))
      .setDescription(description)
      .setFooter({ text: `📅 ${todayStr}` });

    if (img) embed.setThumbnail(img);

    return interaction.editReply({ embeds: [embed] });
  } catch (err) {
    console.error(err);
    return interaction.editReply('❌ خطأ أثناء تحميل CSV أو قراءة البيانات. تأكد أن الرابط منشور ومتاح.');
  }
});

// Handle /calculator command
client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  if (interaction.commandName !== 'calculator') return;

  const action = interaction.options.getString('action', true);
  const heroInput = interaction.options.getString('hero', true);
  const amount = interaction.options.getInteger('amount', true);
  const heroKey = normHero(heroInput);

  await interaction.deferReply({ ephemeral: true });

  try {
    const csvText = await fetchCsvText();
    const rows = parseCsv(csvText);

    if (!rows.length) return interaction.editReply('❌ CSV فاضي أو غير قابل للقراءة.');

    const header = rows[0];
    const dateColIndex = header.findIndex(h => String(h).trim().toLowerCase() === 'date');
    if (dateColIndex === -1) {
      return interaction.editReply('❌ لم يتم العثور على عمود Date.');
    }

    const headerMap = buildHeaderMap(header);
    const cols = headerMap.get(heroKey);

    if (!cols || cols.buyCol == null || cols.sellCol == null) {
      return interaction.editReply(`❌ Please select a hero from the list only.`);
    }

    const today = DateTime.now().setZone('UTC').startOf('day');
    const colAIndex = 0;
    const CYCLE_LENGTH = 28;
    const BEST_BUY_TARGET = 0;
    const BEST_SELL_TARGET = 14;
    const MAX_CARDS_PER_DAY = 5;

    // Get today's column A value
    const todayStr = formatDateYYYYMMDD_Slash(today);
    const todayRow = findRowByDate(rows, dateColIndex, todayStr);
    const todayColA = todayRow ? toNumber(todayRow[colAIndex]) : null;

    if (todayColA == null) {
      return interaction.editReply('❌ لا يوجد بيانات لليوم.');
    }

    const images = await fetchHeroImages();
    const defaultImg = images['hero'] || DEFAULT_HERO_IMAGE;
    const imgRaw = images[heroKey] || defaultImg;
    const img = await resolveImageUrl(imgRaw, defaultImg);

    if (action === 'sell') {
      // SELL: user has X cards to sell, find best prices from ALL days
      const cardsToSell = amount;
      
      // Build a map of colA -> sell price from past data
      const priceByColA = new Map();
      for (let r = 1; r < rows.length; r++) {
        const row = rows[r];
        const colAVal = toNumber(row[colAIndex]);
        const price = toNumber(row[cols.sellCol]);
        if (colAVal != null && price != null) {
          priceByColA.set(colAVal, price);
        }
      }
      
      // Get ALL days (next 28 days = full cycle) with their prices
      const allDays = [];
      for (let dayNum = 0; dayNum < CYCLE_LENGTH; dayNum++) {
        const futureColA = (todayColA + dayNum) % CYCLE_LENGTH;
        
        const sellDate = today.plus({ days: dayNum });
        const sellDateStr = formatDateYYYYMMDD_Slash(sellDate);
        const sellRow = findRowByDate(rows, dateColIndex, sellDateStr);
        let sellPrice = sellRow ? toNumber(sellRow[cols.sellCol]) : null;
        
        if (sellPrice == null) {
          sellPrice = priceByColA.get(futureColA);
        }
        
        if (sellPrice != null) {
          allDays.push({ dayNum, price: sellPrice });
        }
      }
      
      // Sort by price descending (highest price first for selling)
      allDays.sort((a, b) => b.price - a.price);
      
      // Pick best days for selling (highest prices)
      let totalEarnings = 0;
      let remainingCards = cardsToSell;
      const sellPlan = [];
      
      for (const day of allDays) {
        if (remainingCards <= 0) break;
        
        const cardsThisDay = Math.min(remainingCards, MAX_CARDS_PER_DAY);
        remainingCards -= cardsThisDay;
        totalEarnings += day.price * cardsThisDay;
        sellPlan.push({ dayNum: day.dayNum, cards: cardsThisDay, price: day.price, total: day.price * cardsThisDay });
      }
      
      // Sort sell plan by day number for display
      sellPlan.sort((a, b) => a.dayNum - b.dayNum);
      
      const sellPlanText = sellPlan.map(p => 
        `**${formatDayText(p.dayNum)}**: **${p.cards}** card(s) × **${p.price}** = **${p.total}** coins`
      );

      const description = [
        `🎯 **Sell Calculator for ${capitalizeHero(heroInput)}**`,
        '',
        `📦 Cards to sell: **${cardsToSell}**`,
        `📅 Days needed: **${sellPlan.length}** (max 5 cards/day)`,
        '',
        '**Sell Plan (best prices selected):**',
        ...sellPlanText,
        '',
        `💰 **Total estimated earnings: ${totalEarnings > 0 ? totalEarnings : '—'}** coins`
      ].join('\n');

      const embed = new EmbedBuilder()
        .setTitle(`💵 Sell Calculator`)
        .setDescription(description)
        .setColor(0x00FF00);

      if (img) embed.setThumbnail(img);
      return interaction.editReply({ embeds: [embed] });

    } else {
      // BUY: user has X coins, find best prices from ALL days
      const coinsAvailable = amount;
      
      // Build a map of colA -> buy price from past data
      const priceByColA = new Map();
      for (let r = 1; r < rows.length; r++) {
        const row = rows[r];
        const colAVal = toNumber(row[colAIndex]);
        const price = toNumber(row[cols.buyCol]);
        if (colAVal != null && price != null) {
          priceByColA.set(colAVal, price);
        }
      }
      
      // Get ALL days (next 28 days = full cycle) with their prices
      const allDays = [];
      for (let dayNum = 0; dayNum < CYCLE_LENGTH; dayNum++) {
        const futureColA = (todayColA + dayNum) % CYCLE_LENGTH;
        
        const buyDate = today.plus({ days: dayNum });
        const buyDateStr = formatDateYYYYMMDD_Slash(buyDate);
        const buyRow = findRowByDate(rows, dateColIndex, buyDateStr);
        let buyPrice = buyRow ? toNumber(buyRow[cols.buyCol]) : null;
        
        if (buyPrice == null) {
          buyPrice = priceByColA.get(futureColA);
        }
        
        if (buyPrice != null && buyPrice > 0) {
          allDays.push({ dayNum, price: buyPrice });
        }
      }
      
      // Sort by price ascending (lowest price first for buying)
      allDays.sort((a, b) => a.price - b.price);
      
      // Pick best days for buying (lowest prices)
      let totalCards = 0;
      let totalCost = 0;
      let remainingCoins = coinsAvailable;
      const buyPlan = [];
      
      for (const day of allDays) {
        if (remainingCoins < day.price) continue;
        
        const maxCardsCanBuy = Math.floor(remainingCoins / day.price);
        const cardsToBuy = Math.min(maxCardsCanBuy, MAX_CARDS_PER_DAY);
        
        if (cardsToBuy > 0) {
          const costThisDay = cardsToBuy * day.price;
          remainingCoins -= costThisDay;
          totalCards += cardsToBuy;
          totalCost += costThisDay;
          buyPlan.push({ dayNum: day.dayNum, cards: cardsToBuy, price: day.price, total: costThisDay });
        }
      }
      
      // Sort buy plan by day number for display
      buyPlan.sort((a, b) => a.dayNum - b.dayNum);
      
      const buyPlanText = buyPlan.map(p => 
        `**${formatDayText(p.dayNum)}**: **${p.cards}** card(s) × **${p.price}** = **${p.total}** coins`
      );
      
      // Get best buy price for display
      const bestBuyPrice = allDays.length > 0 ? allDays[0].price : null;

      const description = [
        `🎯 **Buy Calculator for ${capitalizeHero(heroInput)}**`,
        '',
        `💰 Coins available: **${coinsAvailable}**`,
        `📊 Best buy price: **${bestBuyPrice ?? '—'}**`,
        '',
        '**Buy Plan (best prices selected):**',
        ...(buyPlanText.length > 0 ? buyPlanText : ['No cards can be purchased with this amount.']),
        '',
        `📦 **Total cards you can buy: ${totalCards}**`,
        `💸 **Total cost: ${totalCost}** coins`,
        `💵 **Remaining: ${coinsAvailable - totalCost}** coins`
      ].join('\n');

      const embed = new EmbedBuilder()
        .setTitle(`💰 Buy Calculator`)
        .setDescription(description)
        .setColor(0x0099FF);

      if (img) embed.setThumbnail(img);
      return interaction.editReply({ embeds: [embed] });
    }
  } catch (err) {
    console.error(err);
    return interaction.editReply('❌ خطأ أثناء الحساب. تأكد من البيانات.');
  }
});

// Run
(async () => {
  await registerCommands();
  await client.login(DISCORD_TOKEN);
})();
