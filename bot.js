// =============================================
// bot.js — TATI UC Store, Telegraf бот
// Ручная оплата: карта / телефон + подтверждение
// =============================================
require('dotenv').config();
const { Telegraf, Markup, session } = require('telegraf');
const express  = require('express');
const cors     = require('cors');
const path     = require('path');
const cron     = require('node-cron');

const config   = require('./config');
const { users, packages, orders, giveaways, promos, settings, vip } = require('./db');
const apiRouter = require('./api/routes');

// =============================================
// ИНИЦИАЛИЗАЦИЯ
// =============================================
const bot = new Telegraf(config.BOT_TOKEN);
bot.use(session());

// Инициализация сессии и анти-бан
bot.use(async (ctx, next) => {
  if (!ctx.session) ctx.session = {};
  if (ctx.from) {
    const u = users.getOrCreate(ctx.from.id, {
      username:   ctx.from.username,
      first_name: ctx.from.first_name,
      last_name:  ctx.from.last_name,
    });
    if (u.is_banned) {
      await ctx.reply('🚫 Ваш аккаунт заблокирован. Обратитесь в поддержку.');
      return;
    }
    ctx.dbUser = u;
  }
  return next();
});

const isAdmin = id => config.ADMIN_IDS.includes(id);
const fmt  = n  => Number(n).toLocaleString('ru-RU');
const fmtR = n  => fmt(n) + ' ₽';
const fmtUC = n => fmt(n) + ' UC';

// =============================================
// ГЛАВНОЕ МЕНЮ
// =============================================
const mainMenu = (userId) => {
  const rows = [
    [Markup.button.webApp('💎 Магазин UC', config.WEBAPP_URL + '/webapp/')],
    [
      Markup.button.callback('👑 VIP Зоны',   'vip_menu'),
      Markup.button.callback('🎟 Розыгрыш',   'giveaway_menu'),
    ],
    [
      Markup.button.callback('💰 Мой баланс', 'my_balance'),
      Markup.button.callback('🎁 Промокод',   'enter_promo'),
    ],
    [
      Markup.button.callback('📋 Мои заказы', 'my_orders'),
      Markup.button.callback('💬 Поддержка',  'support'),
    ],
  ];
  if (isAdmin(userId)) {
    rows.push([Markup.button.webApp('⚙️ Админ-панель', config.WEBAPP_URL + '/admin/')]);
    rows.push([Markup.button.callback('🔔 Ждут подтверждения', 'admin_pending')]);
  }
  return Markup.inlineKeyboard(rows);
};

// =============================================
// /START
// =============================================
bot.start(async ctx => {
  const u = ctx.dbUser;
  const name = settings.get('bot_name') || 'TATI UC Store';
  const msg  = settings.get('welcome_msg') || 'Добро пожаловать!';

  const text = `
🐰 *Привет, ${u.first_name || 'друг'}!* ✨

${msg}

💎 *Ваш баланс:* ${fmtR(u.balance)}
👑 *VIP:* ${u.vip_level > 0 ? `VIP Zone ${u.vip_level}` : 'Нет (покупайте — растите!)'}

💳 *Оплата:* перевод на карту или по СБП
✅ *Выдача:* вручную, в течение 15 минут

👇 Выберите раздел:
  `.trim();

  await ctx.reply(text, { parse_mode: 'Markdown', ...mainMenu(ctx.from.id) });
});

bot.command('menu', async ctx => {
  await ctx.reply('🎮 Главное меню:', mainMenu(ctx.from.id));
});

// =============================================
// МОЙ БАЛАНС
// =============================================
bot.action('my_balance', async ctx => {
  await ctx.answerCbQuery();
  const u = ctx.dbUser;
  const vipInfo = u.vip_level > 0 ? vip.get(u.vip_level) : null;
  const nextVip = vip.get(u.vip_level + 1);
  const pct  = nextVip ? Math.min(100, Math.floor(u.vip_points / nextVip.required_points * 100)) : 100;
  const bar  = nextVip ? '█'.repeat(Math.floor(pct/10)) + '░'.repeat(10-Math.floor(pct/10)) : '██████████';

  const text = `
💰 *Мой аккаунт*

👤 *Имя:* ${u.first_name || '—'} ${u.last_name || ''}
🆔 *ID:* \`${u.telegram_id}\`
💰 *Баланс:* *${fmtR(u.balance)}*
👑 *VIP:* ${u.vip_level > 0 ? `VIP Zone ${u.vip_level}` : 'Нет'}
⭐ *VIP очки:* ${Math.floor(u.vip_points)}
🔥 *Всего потрачено:* ${fmtR(u.total_spent)}
🔗 *Реф. код:* \`${u.ref_code}\`

${nextVip ? `📊 *До VIP Zone ${nextVip.level}:*\n${bar} ${pct}% (${Math.floor(u.vip_points)}/${nextVip.required_points})` : '🏆 Максимальный VIP уровень!'}
  `.trim();

  await ctx.editMessageText(text, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([
      [Markup.button.callback('◀️ Назад', 'back_main')],
    ]),
  });
});

// =============================================
// МОИ ЗАКАЗЫ
// =============================================
bot.action('my_orders', async ctx => {
  await ctx.answerCbQuery();
  const u = ctx.dbUser;
  const myOrders = orders.userOrders(u.telegram_id, 10);

  if (!myOrders.length) {
    await ctx.editMessageText('📋 *Мои заказы*\n\nЗаказов пока нет — сделайте первую покупку! 💎', {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([[Markup.button.callback('◀️ Назад', 'back_main')]]),
    });
    return;
  }

  const statusLabel = {
    pending_payment: '⏳ Ожидает оплаты',
    pending_check:   '🔍 Проверяется',
    completed:       '✅ Выполнен',
    rejected:        '❌ Отклонён',
  };

  let text = '📋 *Мои заказы* (последние 10)\n\n';
  myOrders.forEach((o, i) => {
    text += `*${i+1}.* ${o.pkg_name || fmtUC(o.uc_amount)} — ${fmtR(o.amount)}\n`;
    text += `   ${statusLabel[o.status] || o.status}\n`;
    text += `   📅 ${new Date(o.created_at).toLocaleDateString('ru-RU')}\n\n`;
  });

  await ctx.editMessageText(text, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[Markup.button.callback('◀️ Назад', 'back_main')]]),
  });
});

// =============================================
// VIP МЕНЮ
// =============================================
bot.action('vip_menu', async ctx => {
  await ctx.answerCbQuery();
  const u = ctx.dbUser;
  const levels = vip.all();

  let text = `👑 *VIP Зоны*\n\nВаш уровень: *${u.vip_level > 0 ? 'VIP Zone ' + u.vip_level : 'Нет'}*\n⭐ Очков: *${Math.floor(u.vip_points)}*\n\nNL каждые 100 ₽ покупки = 1 VIP очко:\n\n`;
  const btns = levels.map(l => {
    const icon = u.vip_level >= l.level ? '✅' : u.vip_level + 1 === l.level ? '🔓' : '🔒';
    return [Markup.button.callback(`${icon} ${l.name} — скидка ${l.discount_percent}%`, `vip_info_${l.level}`)];
  });
  btns.push([Markup.button.callback('◀️ Назад', 'back_main')]);

  await ctx.editMessageText(text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(btns) });
});

bot.action(/^vip_info_(\d+)$/, async ctx => {
  await ctx.answerCbQuery();
  const lvl = parseInt(ctx.match[1]);
  const u = ctx.dbUser;
  const level = vip.get(lvl);
  if (!level) return;

  const privs = (level.privileges || '').split('|').filter(Boolean);
  const unlocked = u.vip_level >= lvl;

  let text = `👑 *${level.name}*\n\n💰 *Скидка:* ${level.discount_percent}%\n⭐ *Нужно очков:* ${level.required_points}\n\n🎁 *Привилегии:*\n`;
  privs.forEach(p => { text += `✨ ${p}\n`; });
  text += unlocked ? '\n✅ *Разблокировано*' : `\n🔒 *Заблокировано*\nНужно ещё ${Math.max(0, level.required_points - u.vip_points).toFixed(0)} очков`;

  await ctx.editMessageText(text, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[Markup.button.callback('◀️ К VIP зонам', 'vip_menu')]]),
  });
});

// =============================================
// РОЗЫГРЫШ
// =============================================
bot.action('giveaway_menu', async ctx => {
  await ctx.answerCbQuery();
  const active = giveaways.active();

  if (!active.length) {
    await ctx.editMessageText('🎟 *Розыгрыши*\n\nАктивных розыгрышей нет. Следите за обновлениями! 🔔', {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([[Markup.button.callback('◀️ Назад', 'back_main')]]),
    });
    return;
  }

  const btns = active.map(g => {
    const end  = new Date(g.end_time);
    const diff = end - Date.now();
    const days = Math.floor(diff/(1000*60*60*24));
    const hrs  = Math.floor((diff%(1000*60*60*24))/(1000*60*60));
    return [Markup.button.callback(`🏆 ${g.title} — ${days}д ${hrs}ч`, `gw_${g.id}`)];
  });
  btns.push([Markup.button.callback('◀️ Назад', 'back_main')]);

  await ctx.editMessageText('🎟 *Розыгрыши*\n\nВыберите розыгрыш:', {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard(btns),
  });
});

bot.action(/^gw_(\d+)$/, async ctx => {
  await ctx.answerCbQuery();
  const id = parseInt(ctx.match[1]);
  const g  = giveaways.get(id);
  const u  = ctx.dbUser;
  if (!g) return;

  const cnt    = giveaways.count(id);
  const ticket = giveaways.myTicket(id, u.telegram_id);
  const end    = new Date(g.end_time);
  const diff   = end - Date.now();
  const d = Math.floor(diff/(1000*60*60*24));
  const h = Math.floor((diff%(1000*60*60*24))/(1000*60*60));
  const m = Math.floor((diff%(1000*60*60))/(1000*60));

  const text = `
🏆 *${g.title}*

💎 *Приз:* ${fmtUC(g.uc_amount)}
⏱ *Осталось:* ${d}д ${h}ч ${m}мин
👥 *Участников:* ${cnt}
🎟 *Стоимость:* ${g.ticket_cost_rs} RS

${ticket ? `✅ *Ваш билет:* #${ticket.ticket}` : '❌ Вы ещё не участвуете'}
  `.trim();

  const btns = ticket
    ? [[Markup.button.callback(`🎫 Мой билет: #${ticket.ticket}`, 'noop')]]
    : [[Markup.button.callback(`🎟 Участвовать за ${g.ticket_cost_rs} RS`, `gw_join_${id}`)]];
  btns.push([Markup.button.callback('◀️ К розыгрышам', 'giveaway_menu')]);

  await ctx.editMessageText(text, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(btns) });
});

bot.action(/^gw_join_(\d+)$/, async ctx => {
  const id = parseInt(ctx.match[1]);
  const u  = ctx.dbUser;
  const g  = giveaways.get(id);
  if (!g) return ctx.answerCbQuery('Розыгрыш не найден');

  if (u.vip_points < g.ticket_cost_rs) {
    await ctx.answerCbQuery(`❌ Нужно ${g.ticket_cost_rs} RS, у вас ${Math.floor(u.vip_points)}`);
    return;
  }

  const res = giveaways.join(id, u.telegram_id);
  if (!res.ok) {
    await ctx.answerCbQuery('Вы уже участвуете!');
    return;
  }

  // Списываем RS
  require('./db').db.prepare('UPDATE users SET vip_points=vip_points-? WHERE telegram_id=?').run(g.ticket_cost_rs, u.telegram_id);
  await ctx.answerCbQuery(`✅ Вы участвуете! Билет #${res.ticket}`);
  await ctx.editMessageText(`🎉 *Вы участвуете в розыгрыше!*\n\n🏆 ${g.title}\n🎫 Ваш билет: *#${res.ticket}*`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[Markup.button.callback('◀️ К розыгрышам', 'giveaway_menu')]]),
  });
});

// =============================================
// ПРОМОКОД
// =============================================
bot.action('enter_promo', async ctx => {
  await ctx.answerCbQuery();
  ctx.session.waitFor = 'promo';
  await ctx.editMessageText('🎁 *Промокод*\n\nВведите промокод:', {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([[Markup.button.callback('❌ Отмена', 'back_main')]]),
  });
});

// =============================================
// ПОДДЕРЖКА
// =============================================
bot.action('support', async ctx => {
  await ctx.answerCbQuery();
  const sup = settings.get('support_username') || '@support';
  await ctx.editMessageText(`💬 *Поддержка*\n\nЕсли возникли вопросы — напишите нам:\n\n👤 ${sup}\n\n⏱ Время ответа: до 15 минут`, {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([
      [Markup.button.url('💬 Написать', `https://t.me/${sup.replace('@','')}`)],
      [Markup.button.callback('◀️ Назад', 'back_main')],
    ]),
  });
});

// =============================================
// НАЗАД
// =============================================
bot.action('back_main', async ctx => {
  await ctx.answerCbQuery();
  await ctx.editMessageText('🎮 *Главное меню*\n\nВыберите раздел:', {
    parse_mode: 'Markdown',
    ...mainMenu(ctx.from.id),
  });
});

bot.action('noop', ctx => ctx.answerCbQuery());

// =============================================
// ОБРАБОТКА ОПЛАТЫ ЗАКАЗА (callback из Web App через бота)
// Пользователь создал заказ в Web App и нажал "Я оплатил"
// =============================================
bot.action(/^paid_(\w+)$/, async ctx => {
  const uuid = ctx.match[1];
  const order = orders.get(uuid);
  if (!order || order.user_id !== ctx.from.id) return ctx.answerCbQuery('Заказ не найден');

  if (order.status !== 'pending_payment') {
    await ctx.answerCbQuery('Этот заказ уже обработан');
    return;
  }

  orders.setPaid(uuid);
  await ctx.answerCbQuery('✅ Принято! Ждите подтверждения.');

  await ctx.editMessageText(
    `⏳ *Заказ #${uuid.slice(0,8)} — ожидает проверки*\n\nВаш платёж отправлен на проверку администратору.\nОбычно это занимает до 15 минут.\n\n💎 Заказ: ${fmtUC(order.uc_amount)}\n💰 Сумма: ${fmtR(order.amount)}`,
    { parse_mode: 'Markdown', ...Markup.inlineKeyboard([[Markup.button.callback('📋 Мои заказы', 'my_orders')]]) }
  );

  // Уведомляем всех админов
  for (const adminId of config.ADMIN_IDS) {
    try {
      const u = users.get(order.user_id);
      await bot.telegram.sendMessage(adminId,
        `🔔 *НОВЫЙ ЧЕК НА ПРОВЕРКУ!*\n\n` +
        `👤 ${u?.first_name || '?'} (@${u?.username || '?'}) [${order.user_id}]\n` +
        `💎 UC: ${fmtUC(order.uc_amount)}\n` +
        `💰 Сумма: ${fmtR(order.amount)}\n` +
        `💳 Способ: ${order.payment_method === 'card' ? 'Карта' : 'Телефон/СБП'}\n` +
        `🎮 PUBG ID: ${order.pubg_id || '—'}\n` +
        `📝 Ник: ${order.pubg_nick || '—'}`,
        {
          parse_mode: 'Markdown',
          ...Markup.inlineKeyboard([
            [
              Markup.button.callback('✅ Выдано!', `admin_ok_${uuid}`),
              Markup.button.callback('❌ Отклонить', `admin_rej_${uuid}`),
            ],
          ]),
        }
      );
    } catch (e) { console.error('Admin notify fail:', e.message); }
  }
});

// =============================================
// ADMIN — ПОДТВЕРДИТЬ ЗАКАЗ
// =============================================
bot.action(/^admin_ok_(.+)$/, async ctx => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const uuid = ctx.match[1];
  const order = orders.get(uuid);
  if (!order) return ctx.answerCbQuery('Заказ не найден');

  orders.complete(uuid);
  // Начисляем VIP очки
  const pts = Math.floor(order.amount * config.VIP_POINTS_PER_RUB);
  const newVip = users.addVipPoints(order.user_id, pts);
  users.addSpent(order.user_id, order.amount);

  await ctx.answerCbQuery('✅ Заказ выдан!');
  await ctx.editMessageText(
    ctx.callbackQuery.message.text + '\n\n✅ *ВЫДАНО АДМИНИСТРАТОРОМ*',
    { parse_mode: 'Markdown' }
  );

  // Уведомляем покупателя
  try {
    let msg = `🎉 *UC выданы!*\n\n💎 ${fmtUC(order.uc_amount)} зачислены на ваш аккаунт PUBG!\n💰 Оплачено: ${fmtR(order.amount)}\n\n⭐ +${pts} VIP очков начислено!`;
    if (newVip) msg += `\n\n🎊 *Поздравляем! Вы достигли VIP Zone ${newVip}!* 👑`;
    await bot.telegram.sendMessage(order.user_id, msg, { parse_mode: 'Markdown' });
  } catch (e) { console.error('Buyer notify fail:', e.message); }
});

// ADMIN — ОТКЛОНИТЬ
bot.action(/^admin_rej_(.+)$/, async ctx => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const uuid = ctx.match[1];
  ctx.session.rejectUuid = uuid;
  ctx.session.waitFor    = 'reject_reason';

  await ctx.answerCbQuery('Введите причину отклонения в чат');
  await bot.telegram.sendMessage(ctx.from.id, `❌ Введите причину отклонения заказа #${uuid.slice(0,8)}:`, {
    ...Markup.forceReply(),
  });
});

// ADMIN — список ожидающих
bot.action('admin_pending', async ctx => {
  if (!isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  await ctx.answerCbQuery();
  const pending = orders.pending();

  if (!pending.length) {
    await ctx.reply('✅ Нет заказов на проверку!');
    return;
  }

  await ctx.reply(`🔔 *${pending.length} заказов ждут проверки:*`, { parse_mode: 'Markdown' });

  for (const o of pending.slice(0, 10)) {
    await ctx.reply(
      `📦 *Заказ #${o.uuid.slice(0,8)}*\n👤 ${o.first_name||'?'} (@${o.username||'?'}) [${o.user_id}]\n💎 ${fmtUC(o.uc_amount)}\n💰 ${fmtR(o.amount)}\n💳 ${o.payment_method === 'card' ? 'Карта' : 'Телефон/СБП'}\n🎮 PUBG ID: ${o.pubg_id||'—'}\n📅 ${new Date(o.paid_at).toLocaleString('ru-RU')}`,
      {
        parse_mode: 'Markdown',
        ...Markup.inlineKeyboard([
          [
            Markup.button.callback('✅ Выдано', `admin_ok_${o.uuid}`),
            Markup.button.callback('❌ Отклонить', `admin_rej_${o.uuid}`),
          ],
        ]),
      }
    );
  }
});

// ADMIN /admin команда — статистика
bot.command('admin', async ctx => {
  if (!isAdmin(ctx.from.id)) return ctx.reply('⛔ Нет доступа');
  const us = users.stats();
  const os = orders.stats();

  await ctx.reply(`
⚙️ *Статистика TATI UC Store*

👥 Пользователей: ${us.total}
📈 Активны сегодня: ${us.active_today}
🚫 Заблокировано: ${us.banned}

💰 Выручка всего: ${fmtR(os.revenue)}
💸 Выручка сегодня: ${fmtR(os.today_rev)}
✅ Выполнено заказов: ${os.completed}
⏳ На проверке: ${os.pending}
  `.trim(), {
    parse_mode: 'Markdown',
    ...Markup.inlineKeyboard([
      [Markup.button.callback('🔔 Ждут проверки', 'admin_pending')],
      [Markup.button.webApp('⚙️ Админ-панель', config.WEBAPP_URL + '/admin/')],
    ]),
  });
});

// ADMIN рассылка
bot.command('broadcast', async ctx => {
  if (!isAdmin(ctx.from.id)) return;
  const text = ctx.message.text.replace('/broadcast ', '').trim();
  if (!text) return ctx.reply('Использование: /broadcast <текст>');

  const all = users.all(10000, 0);
  let ok = 0, fail = 0;
  await ctx.reply(`📢 Рассылка ${all.length} пользователям...`);
  for (const u of all) {
    try {
      await bot.telegram.sendMessage(u.telegram_id, text, { parse_mode: 'Markdown' });
      ok++;
      await new Promise(r => setTimeout(r, 35));
    } catch { fail++; }
  }
  await ctx.reply(`✅ Готово!\nОтправлено: ${ok}\nОшибок: ${fail}`);
});

// =============================================
// ТЕКСТОВЫЕ СООБЩЕНИЯ (промокод, причина отказа)
// =============================================
bot.on('text', async ctx => {
  const text = ctx.message.text;
  const sess = ctx.session;

  // Промокод
  if (sess.waitFor === 'promo') {
    sess.waitFor = null;
    const res = promos.validate(text.trim());
    if (!res.valid) {
      const err = { not_found: 'Промокод не найден', expired: 'Срок действия истёк', limit: 'Лимит использований исчерпан' };
      await ctx.reply(`❌ ${err[res.reason] || 'Неверный промокод'}`, {
        ...Markup.inlineKeyboard([[Markup.button.callback('◀️ Меню', 'back_main')]]),
      });
      return;
    }
    promos.use(res.promo.id);
    const disc = res.promo.discount_type === 'percent' ? `${res.promo.discount_value}%` : fmtR(res.promo.discount_value);
    sess.activePromo = res.promo;
    await ctx.reply(`✅ *Промокод активирован!*\n\n🎁 Скидка: *${disc}*\nПрименяется при следующей покупке в Web App.`, {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([[Markup.button.webApp('💎 Купить UC', config.WEBAPP_URL + '/webapp/')]]),
    });
    return;
  }

  // Причина отклонения (для администратора)
  if (sess.waitFor === 'reject_reason' && sess.rejectUuid && isAdmin(ctx.from.id)) {
    const uuid  = sess.rejectUuid;
    const reason = text.trim();
    sess.waitFor    = null;
    sess.rejectUuid = null;

    const order = orders.get(uuid);
    orders.reject(uuid, reason);

    await ctx.reply(`✅ Заказ #${uuid.slice(0,8)} отклонён.\nПричина: ${reason}`);

    // Уведомляем покупателя
    if (order) {
      try {
        await bot.telegram.sendMessage(
          order.user_id,
          `❌ *Заказ отклонён*\n\n💎 Заказ на ${fmtUC(order.uc_amount)} отклонён.\n📝 Причина: ${reason}\n\nЕсли считаете ошибкой — обратитесь в поддержку.`,
          { parse_mode: 'Markdown' }
        );
      } catch {}
    }
    return;
  }

  if (!text.startsWith('/')) {
    await ctx.reply('👇 Используйте кнопки меню:', mainMenu(ctx.from.id));
  }
});

// =============================================
// CRON — авто-завершение розыгрышей
// =============================================
cron.schedule('*/5 * * * *', async () => {
  const { db } = require('./db');
  const expired = db.prepare("SELECT * FROM giveaways WHERE status='active' AND end_time<=datetime('now')").all();
  for (const g of expired) {
    const parts = JSON.parse(g.participants_json || '[]');
    if (!parts.length) {
      giveaways.update(g.id, { status: 'no_participants' });
      continue;
    }
    const winner = parts[Math.floor(Math.random() * parts.length)];
    giveaways.update(g.id, { status: 'completed', winner_id: winner.uid });
    try {
      await bot.telegram.sendMessage(winner.uid,
        `🎉 *Вы выиграли!*\n\n🏆 ${g.title}\n💎 Приз: ${fmtUC(g.uc_amount)}\n\nНапишите в поддержку для получения приза!`,
        { parse_mode: 'Markdown' }
      );
    } catch {}
    // Уведомляем админов
    for (const adminId of config.ADMIN_IDS) {
      try {
        await bot.telegram.sendMessage(adminId, `🏆 Розыгрыш "${g.title}" завершён!\nПобедитель: ${winner.uid}\nУчастников: ${parts.length}`);
      } catch {}
    }
  }
});

// =============================================
// EXPRESS + СТАТИКА
// =============================================
const app = express();
app.use(cors({ origin: '*' }));
app.use(express.json());

// Статика
app.use('/webapp',  express.static(path.join(__dirname, 'webapp')));
app.use('/admin',   express.static(path.join(__dirname, 'admin-panel')));

// API
app.use('/api', apiRouter(bot));

// Health check
app.get('/health', (_, res) => res.json({ ok: true }));

// =============================================
// ЗАПУСК
// =============================================
app.listen(config.PORT, () => {
  console.log(`✅ Сервер запущен: http://localhost:${config.PORT}`);
  console.log(`📱 Web App:       http://localhost:${config.PORT}/webapp/`);
  console.log(`⚙️  Админ:         http://localhost:${config.PORT}/admin/`);
});

bot.launch()
  .then(() => console.log('🤖 Бот запущен!'))
  .catch(e => console.error('Bot error:', e));

process.once('SIGINT',  () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));

module.exports = { bot, app };
