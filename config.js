// config.js — Центральная конфигурация
require('dotenv').config();

module.exports = {
  BOT_TOKEN:   process.env.BOT_TOKEN  || 'YOUR_BOT_TOKEN',
  WEBAPP_URL:  process.env.WEBAPP_URL || 'http://localhost:3000',
  ADMIN_IDS:   (process.env.ADMIN_IDS || '').split(',').map(s => parseInt(s.trim())).filter(Boolean),
  JWT_SECRET:  process.env.JWT_SECRET || 'dev_secret_change_in_prod',

  // Реквизиты оплаты
  PAYMENT: {
    card_number: process.env.CARD_NUMBER || '0000 0000 0000 0000',
    card_bank:   process.env.CARD_BANK   || 'Тинькофф',
    card_name:   process.env.CARD_NAME   || 'Получатель',
    phone:       process.env.PHONE_NUMBER|| '+7 (900) 000-00-00',
    phone_name:  process.env.PHONE_NAME  || 'Получатель',
  },

  PORT:     parseInt(process.env.PORT) || 3000,
  NODE_ENV: process.env.NODE_ENV       || 'development',
  DB_PATH:  process.env.DB_PATH        || './data/bot.db',

  // VIP: 0.01 очко за 1 рубль (100 руб = 1 очко)
  VIP_POINTS_PER_RUB: 0.01,
};
