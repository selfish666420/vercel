// Telegram AI Trader entry
const { exec } = require('child_process');
const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

// Telegram + AI + Exchange imports
const TelegramBot = require('node-telegram-bot-api');
const OpenAI = require('openai');
const ccxt = require('ccxt');
const GMGNClient = require('./gmgn-client');
const { saveMessage, saveTrade, getMessages, getTrades } = require('./chat-storage');

const token = process.env.TELEGRAM_TOKEN;
const openaiKey = process.env.OPENAI_API_KEY;
const binanceKey = process.env.BINANCE_API_KEY;
const binanceSecret = process.env.BINANCE_API_SECRET;
const gmgnKey = process.env.GMGN_API_KEY;
const gmgnSecret = process.env.GMGN_API_SECRET;

if (!token) {
  console.error('TELEGRAM_TOKEN not set in environment');
} 
if (!openaiKey) {
  console.warn('OPENAI_API_KEY not set — AI features will be disabled');
}

let bot = null;
let ai = null;
let binanceExchange = null;
let gmgnClient = null;
const pendingTrades = {}; // Track pending trade confirmations

// GMGN skills cache (from gmgn.ai/static/opstatic/skills.json)
const gmgnSkills = {
  "5min-trending-tokens": { title: "5-Min Trending Tokens", category: "data-analytics", description: "Scan top trading tokens over past 5 min" },
  "pumpfun-trending-tokens": { title: "Pump.fun Trending Tokens", category: "data-analytics", description: "Query hottest Pump.fun tokens" },
  "query-5m-hot-search-tokens": { title: "Query 5m Hot Search Tokens", category: "data-analytics", description: "Most-searched token rankings" },
  "pumpfun-newly-created-tokens": { title: "Pump.fun Newly Created Tokens", category: "data-analytics", description: "Freshly created Pump.fun tokens" },
  "token-basic-info": { title: "Token Basic Info", category: "data-analytics", description: "Query token price, market cap, liquidity, holders" },
  "kol-bought-new-tokens": { title: "KOL-Bought New Tokens", category: "data-analytics", description: "New tokens with KOL buys" },
  "newly-created-tokens": { title: "Newly Created Tokens", category: "data-analytics", description: "Tokens just created on launchpads" },
  "migrated-tokens": { title: "Migrated Tokens", category: "data-analytics", description: "Tokens migrated from launchpad to DEX" },
  "migrated-token-quality-screener": { title: "Migrated Token Quality Screener", category: "data-analytics", description: "Screen migrated tokens by quality filters" },
  "near-completion-tokens": { title: "Near Completion Tokens", category: "data-analytics", description: "Tokens close to bonding curve completion" }
};

try {
  if (token) bot = new TelegramBot(token, { polling: true });
  if (openaiKey) ai = new OpenAI({ apiKey: openaiKey });
  if (binanceKey && binanceSecret) {
    binanceExchange = new ccxt.binance({
      apiKey: binanceKey,
      secret: binanceSecret,
      sandbox: true, // Use testnet
      enableRateLimit: true
    });
  }
  // GMGN custom client
  if (gmgnKey && gmgnSecret) {
    gmgnClient = new GMGNClient(gmgnKey, gmgnSecret);
    console.log('GMGN client initialized.');
  } else {
    console.warn('GMGN API keys not set — GMGN trading disabled.');
  }
} catch (e) {
  console.error('Failed to initialize clients', e?.message || e);
}

function safeReply(chatId, text, opts = {}) {
  if (!bot) return console.warn('Bot not initialized');
  saveMessage(chatId, 'bot', text);
  return bot.sendMessage(chatId, text, { parse_mode: 'Markdown', ...opts }).catch(err => {
    console.error('sendMessage failed', err?.message || err);
  });
}

if (bot) {
  // Capture all incoming messages for local storage
  bot.on('message', (msg) => {
    saveMessage(msg.chat.id, 'user', msg.text || '[non-text message]');
  });

  bot.onText(/\/start/, (msg) => {
    const chatId = msg.chat.id;
    const help = `Welcome to the AI Trader bot.\nCommands:\n` +
                 `/help - show this message\n` +
                 `/skills - list GMGN available skills\n` +
                 `/skill <name> - get info on a GMGN skill\n` +
                 `/scan <chain> <interval> - run GMGN trending scan (e.g. /scan sol 5m)\n` +
                 `/analyze <symbol> - fetch token info and ask OpenAI for a trade suggestion\n` +
                 `/trade <exchange> <action> <symbol> <amount> - place order\n` +
                 `/history - view local chat history\n` +
                 `/echo <text> - debug`;
    safeReply(chatId, help);
  });

  bot.onText(/\/help/, (msg) => {
    safeReply(msg.chat.id, 'See /start for commands.');
  });

  bot.onText(/\/history/, (msg) => {
    const chatId = msg.chat.id;
    const messages = getMessages(chatId, 20);
    if (messages.length === 0) {
      safeReply(chatId, 'No chat history found.');
      return;
    }
    let history = '*Recent Chat History (last 20):*\n\n';
    messages.forEach((m, i) => {
      const time = new Date(m.timestamp).toLocaleString();
      history += `${i+1}. [${time}] *${m.sender.toUpperCase()}*:\n${m.text.substring(0, 100)}${m.text.length > 100 ? '...' : ''}\n\n`;
    });
    safeReply(chatId, history);
  });

  bot.onText(/\/echo (.+)/, (msg, match) => {
    safeReply(msg.chat.id, `Echo: ${match[1]}`);
  });

  // List GMGN skills
  bot.onText(/\/skills/, (msg) => {
    const chatId = msg.chat.id;
    const skillsList = Object.entries(gmgnSkills)
      .map(([slug, skill]) => `• *${skill.title}* (${slug})\n  ${skill.description}`)
      .join('\n\n');
    safeReply(chatId, `*Available GMGN Skills:*\n\n${skillsList}\n\nUse /skill <name> for details.`);
  });

  // Get skill details
  bot.onText(/\/skill (\S+)/, (msg, match) => {
    const chatId = msg.chat.id;
    const skillName = match[1].toLowerCase();
    const skill = gmgnSkills[skillName];
    
    if (!skill) {
      safeReply(chatId, `Skill "${skillName}" not found. Try /skills to list all.`);
      return;
    }

    const details = `*${skill.title}*\n\nSlug: \`${skillName}\`\nCategory: ${skill.category}\n\nDescription:\n${skill.description}\n\nUse gmgn-cli or /scan to query data using this skill.`;
    safeReply(chatId, details);
  });

  // /scan <chain> <interval>
  bot.onText(/\/scan (\S+)\s*(\S*)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const chain = match[1];
    const interval = match[2] || '5m';
    safeReply(chatId, `Running gmgn-cli market trending --chain ${chain} --interval ${interval} ...`);

    const gmgnCliPath = 'C:\\Users\\unsee\\AppData\\Roaming\\npm\\gmgn-cli.cmd';
    const cmd = `"${gmgnCliPath}" market trending --chain ${chain} --interval ${interval} --raw`;
    exec(cmd, { timeout: 60_000 }, async (err, stdout, stderr) => {
      if (err) {
        console.error('gmgn-cli error', err?.message || err);
        safeReply(chatId, `gmgn-cli failed: ${err.message || stderr || 'unknown error'}`);
        return;
      }

      try {
        const data = JSON.parse(stdout || stderr);
        if (!data.data || !data.data.rank) {
          safeReply(chatId, 'No trending tokens found.');
          return;
        }

        const tokens = data.data.rank.slice(0, 5); // Top 5 tokens
        let formatted = '*Top Trending Tokens on ' + chain.toUpperCase() + ':*\n\n';
        
        tokens.forEach((token, i) => {
          formatted += `${i+1}. *${token.symbol}* (${token.name})\n`;
          formatted += `   Price: $${token.price?.toFixed(8) || 'N/A'} | Volume: $${token.volume?.toLocaleString() || 'N/A'}\n`;
          formatted += `   Market Cap: $${token.market_cap?.toLocaleString() || 'N/A'} | Liquidity: $${token.liquidity?.toLocaleString() || 'N/A'}\n`;
          formatted += `   Holders: ${token.holder_count || 'N/A'} | Top 10: ${(token.top_10_holder_rate * 100)?.toFixed(1) || 'N/A'}%\n`;
          formatted += `   Risk: Rug ${(token.rug_ratio * 100)?.toFixed(1) || 'N/A'}% | Bots ${(token.bot_degen_rate * 100)?.toFixed(1) || 'N/A'}%\n\n`;
        });

        safeReply(chatId, formatted);

        // Send to OpenAI for analysis
        if (ai) {
          const tokenSummary = tokens.map(t => 
            `${t.symbol}: $${t.price?.toFixed(8)} | Vol: $${t.volume?.toLocaleString()} | MC: $${t.market_cap?.toLocaleString()} | Rug Risk: ${(t.rug_ratio * 100)?.toFixed(1)}%`
          ).join('\n');

          try {
            const response = await ai.chat.completions.create({
              model: 'gpt-4',
              messages: [{
                role: 'user',
                content: `Analyze these trending tokens on ${chain} and provide brief trading insights:\n\n${tokenSummary}\n\nFor each token, suggest: Buy/Hold/Avoid with 1-2 reasons.`
              }],
              max_tokens: 500
            });

            const analysis = response.choices[0]?.message?.content || 'No analysis available';
            safeReply(chatId, `*AI Analysis:*\n\n${analysis}`);
          } catch (aiErr) {
            console.error('OpenAI error', aiErr?.message || aiErr);
          }
        }
      } catch (parseErr) {
        console.error('JSON parse error', parseErr?.message || parseErr);
        safeReply(chatId, 'Failed to parse scan results.');
      }
    });
  });

  // /analyze <symbol>
  bot.onText(/\/analyze (\S+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const symbol = match[1];
    safeReply(chatId, `Analyzing ${symbol}...`);

    // Try to get token info from gmgn-cli if available
    let tokenInfo = null;
    try {
      tokenInfo = await new Promise((resolve) => {
        const gmgnCliPath = 'C:\\Users\\unsee\\AppData\\Roaming\\npm\\gmgn-cli.cmd';
        exec(`"${gmgnCliPath}" token basic-info --symbol ${symbol} --raw`, { timeout: 30_000 }, (err, stdout, stderr) => {
          if (err) return resolve(null);
          try { resolve(stdout || stderr); } catch (e) { resolve(null); }
        });
      });
    } catch (e) {
      tokenInfo = null;
    }

    const promptParts = [];
    promptParts.push(`You are an on-chain trading assistant. Provide a short trading suggestion (Buy/Hold/Sell) and a concise rationale (2-3 bullet points) for the token symbol: ${symbol}.`);
    if (tokenInfo) {
      promptParts.push('\nToken info (raw):\n' + tokenInfo.slice(0, 4000));
    } else {
      promptParts.push('\nNo gmgn-cli token info available. Use general on-chain signals and common sense.');
    }

    if (!ai) {
      safeReply(chatId, 'OpenAI key missing — cannot analyze. Here is token info if any:\n' + (tokenInfo || 'none'));
      return;
    }

    try {
      const response = await ai.chat.completions.create({
        model: 'gpt-3.5-turbo',
        messages: [{ role: 'user', content: promptParts.join('\n') }],
        max_tokens: 400,
        temperature: 0.2
      });

      const text = response?.choices?.[0]?.message?.content || JSON.stringify(response).slice(0,2000);
      safeReply(chatId, `AI Analysis for ${symbol}:\n\n${text}`);
    } catch (e) {
      console.error('OpenAI call failed', e?.message || e);
      safeReply(chatId, `OpenAI request failed: ${e.message || e}`);
    }
  });

  // /trade <exchange> <action> <symbol> <amount>
  bot.onText(/\/trade (\S+) (\S+) (\S+) (\S+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const exch = match[1].toLowerCase(); // binance or gmgn
    const action = match[2].toLowerCase(); // buy or sell
    const symbol = match[3].toUpperCase();
    const amount = parseFloat(match[4]);

    if (!['binance', 'gmgn'].includes(exch)) {
      safeReply(chatId, 'Exchange must be "binance" or "gmgn" (e.g. /trade binance buy BTCUSDT 0.001)');
      return;
    }

    if (!['buy', 'sell'].includes(action)) {
      safeReply(chatId, 'Action must be "buy" or "sell".');
      return;
    }

    if (exch === 'binance' && !binanceExchange) {
      safeReply(chatId, 'Binance API not configured — set BINANCE_API_KEY / BINANCE_API_SECRET in .env');
      return;
    }

    if (exch === 'gmgn' && !gmgnClient) {
      safeReply(chatId, 'GMGN API not configured — set GMGN_API_KEY / GMGN_API_SECRET in .env');
      return;
    }

    if (isNaN(amount) || amount <= 0) {
      safeReply(chatId, 'Amount must be a positive number.');
      return;
    }

    // Store pending trade and ask for confirmation
    const tradeId = `${chatId}_${Date.now()}`;
    pendingTrades[tradeId] = { chatId, exch, action, symbol, amount, timestamp: Date.now() };

    const confirmMsg = `*Confirm Trade Request:*\nExchange: ${exch.toUpperCase()}\nAction: ${action.toUpperCase()}\nSymbol: ${symbol}\nAmount: ${amount}\n\nReply with:\n✅ /confirm_trade ${tradeId}\n❌ /cancel_trade ${tradeId}`;
    safeReply(chatId, confirmMsg);
  });

  // Confirm trade
  bot.onText(/\/confirm_trade (\S+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    const tradeId = match[1];
    const trade = pendingTrades[tradeId];

    if (!trade) {
      safeReply(chatId, 'Trade request not found or expired.');
      return;
    }

    if (trade.chatId !== chatId) {
      safeReply(chatId, 'Unauthorized.');
      return;
    }

    delete pendingTrades[tradeId];

    try {
      if (trade.exch === 'binance') {
        safeReply(chatId, `Placing ${trade.action} order on BINANCE for ${trade.amount} ${trade.symbol}...`);
        const order = await binanceExchange.createMarketOrder(
          trade.symbol,
          trade.action,
          trade.amount
        );
        const orderSummary = `*Order Placed (BINANCE - Testnet)*\nID: ${order.id}\nSymbol: ${order.symbol}\nAction: ${trade.action}\nAmount: ${trade.amount}\nStatus: ${order.status}\nTimestamp: ${new Date(order.timestamp).toISOString()}`;
        safeReply(chatId, orderSummary);
        
        // Log trade locally
        saveTrade(chatId, {
          exchange: 'binance',
          action: trade.action,
          symbol: trade.symbol,
          amount: trade.amount,
          orderId: order.id,
          status: order.status
        });
      } else if (trade.exch === 'gmgn') {
        safeReply(chatId, `Placing ${trade.action} order on GMGN for ${trade.amount} ${trade.symbol}...`);
        // Use GMGN custom client — assumes symbol is chain:tokenAddress or similar
        const order = await gmgnClient.placeMarketOrder(
          'sol', // Default chain — update based on symbol parsing
          trade.symbol, // Token address or symbol
          trade.action,
          trade.amount
        );
        const orderSummary = `*Order Placed (GMGN)*\nID: ${order.orderId || order.id || 'pending'}\nSymbol: ${trade.symbol}\nAction: ${trade.action}\nAmount: ${trade.amount}\nStatus: ${order.status || 'submitted'}\nResponse: ${JSON.stringify(order).slice(0, 1000)}`;
        safeReply(chatId, orderSummary);
      }
    } catch (e) {
      console.error('Order placement failed', e?.message || e);
      safeReply(chatId, `Order failed: ${e.message || e}`);
    }
  });

  // Cancel trade
  bot.onText(/\/cancel_trade (\S+)/, (msg, match) => {
    const chatId = msg.chat.id;
    const tradeId = match[1];
    const trade = pendingTrades[tradeId];

    if (!trade) {
      safeReply(chatId, 'Trade request not found or expired.');
      return;
    }

    if (trade.chatId !== chatId) {
      safeReply(chatId, 'Unauthorized.');
      return;
    }

    delete pendingTrades[tradeId];
    safeReply(chatId, 'Trade cancelled.');
  });

  bot.on('polling_error', (err) => {
    console.error('Polling error', err?.message || err);
  });
}

app.get('/', (req, res) => {
  res.send(`Telegram AI trader is running. Bot ${token ? 'started' : 'not started'}`);
});

app.listen(PORT, () => {
  console.log(`Server running on port:${PORT}`);
});

console.log('Index loaded.');
