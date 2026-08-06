const fs = require('fs');
const path = require('path');

const dbPath = path.join(__dirname, 'chat_history.json');
const MAX_MESSAGES_PER_CHAT = 200;
const MAX_TRADES_PER_CHAT = 100;

function ensureDBExists() {
  if (!fs.existsSync(dbPath)) {
    fs.writeFileSync(dbPath, JSON.stringify({ messages: [], trades: [] }, null, 2));
  }
}

function readDB() {
  ensureDBExists();
  try {
    return JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  } catch (e) {
    console.error('Failed to read chat DB', e?.message);
    return { messages: [], trades: [] };
  }
}

function writeDB(data) {
  try {
    fs.writeFileSync(dbPath, JSON.stringify(data, null, 2));
  } catch (e) {
    console.error('Failed to write chat DB', e?.message);
  }
}

function trimRecords(records, chatId, limit) {
  const matching = [];
  const retained = [];

  for (const record of records) {
    if (record.chatId === chatId) {
      matching.push(record);
    } else {
      retained.push(record);
    }
  }

  const startIndex = Math.max(matching.length - limit, 0);
  return retained.concat(matching.slice(startIndex));
}

function saveMessage(chatId, sender, text, timestamp = Date.now()) {
  const db = readDB();
  db.messages.push({
    chatId,
    sender, // 'user' or 'bot'
    text,
    timestamp
  });
  db.messages = trimRecords(db.messages, chatId, MAX_MESSAGES_PER_CHAT);
  writeDB(db);
}

function saveTrade(chatId, tradeData, timestamp = Date.now()) {
  const db = readDB();
  db.trades.push({
    chatId,
    ...tradeData,
    timestamp
  });
  db.trades = trimRecords(db.trades, chatId, MAX_TRADES_PER_CHAT);
  writeDB(db);
}

function getMessages(chatId, limit = 50) {
  const db = readDB();
  return db.messages
    .filter(m => m.chatId === chatId)
    .slice(-limit);
}

function getTrades(chatId, limit = 20) {
  const db = readDB();
  return db.trades
    .filter(t => t.chatId === chatId)
    .slice(-limit);
}

function getAllChats() {
  const db = readDB();
  const chats = new Set(db.messages.map(m => m.chatId));
  return Array.from(chats);
}

module.exports = {
  saveMessage,
  saveTrade,
  getMessages,
  getTrades,
  getAllChats
};
