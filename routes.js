// =============================================
// api/routes.js — REST API
// =============================================
const express = require('express');
const jwt     = require('jsonwebtoken');
const crypto  = require('crypto');
const config  = require('../config');
const { users, packages, orders, giveaways, promos, settings, vip } = require('../db');

// =============================================
// AUTH MIDDLEWARE
// =============================================

// Проверка Telegram initData
function validateInitData(initData) {
  try {
    const params = new URLSearchParams(initData);
    const hash   = params.get('hash');
    params.delete('hash');
    const str = [...params.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => `${k}=${v}`).join('\n');
    const key = crypto.createHmac('sha256', 'WebAppData').update(config.BOT_TOKEN).digest();
    const sig = crypto.createHmac('sha256', key).update(str).digest('hex');
    if (sig !== hash) return null;
    return JSON.parse(params.get('user') || '{}');
  } catch { return null; }
}

const authUser = (req, res, next) => {
  const initData = req.headers['x-telegram-init-data'];
  if (initData) {
    const userData = validateInitData(initData);
    if (!userData) return res.status(401).json({ error: 'Invalid initData' });
    req.userId  = userData.id;
    req.tgUser  = userData;
    return next();
  }
  // DEV mode — тестовый заголовок
  if (config.NODE_ENV === 'development') {
    const testId = parseInt(req.headers['x-test-user-id'] || '0');
    if (testId) { req.userId = testId; return next(); }
  }
  return res.status(401).json({ error: 'No auth' });
};

const authAdmin = (req, res, next) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'No token' });
  try {
    const decoded = jwt.verify(token, config.JWT_SECRET);
    if (!decoded.isAdmin) return res.status(403).json({ error: 'Not admin' });
    req.adminId = decoded.userId;
    next();
  } catch { res.status(401).json({ error: 'Invalid token' }); }
};

// =============================================
// РОУТЕР
// =============================================
module.exports = (bot) => {
  const r = express.Router();

  // ---- AUTH ----
  r.post('/auth/admin', (req, res) => {
    const { telegram_id, password } = req.body;
    const adminPass = settings.get('admin_password') || 'admin123';
    if (!config.ADMIN_IDS.includes(parseInt(telegram_id)))
      return res.status(403).json({ error: 'Не администратор' });
    if (password !== adminPass)
      return res.status(401).json({ error: 'Неверный пароль' });
    const token = jwt.sign({ userId: telegram_id, isAdmin: true }, config.JWT_SECRET, { expiresIn: '24h' });
    res.json({ token });
  });

  // ---- PUBLIC ----
  r.get('/packages', (_, res) => res.json(packages.all()));
  r.get('/vip-levels', (_, res) => res.json(vip.all()));
  r.get('/giveaways', (_, res) => {
    const list = giveaways.active().map(g => ({
      ...g,
      participants_count: JSON.parse(g.participants_json||'[]').length,
      participants_json: undefined,
    }));
    res.json(list);
  });
  r.get('/settings/public', (_, res) => {
    const s = settings.all();
    res.json({
      bot_name:        s.bot_name,
      support_username: s.support_username,
      channel_username: s.channel_username,
      welcome_msg:      s.welcome_msg,
      rules:            s.rules,
      // Реквизиты оплаты (публичные данные)
      payment: {
        card_number: config.PAYMENT.card_number,
        card_bank:   config.PAYMENT.card_bank,
        card_name:   config.PAYMENT.card_name,
        phone:       config.PAYMENT.phone,
        phone_name:  config.PAYMENT.phone_name,
      },
    });
  });

  // ---- USER ----
  r.get('/user/profile', authUser, (req, res) => {
    const u       = users.getOrCreate(req.userId, req.tgUser || {});
    const vipInfo = u.vip_level > 0 ? vip.get(u.vip_level) : null;
    const nextVip = vip.get(u.vip_level + 1);
    const history = orders.userOrders(u.telegram_id, 10);
    res.json({ ...u, vip_info: vipInfo, next_vip: nextVip, history });
  });

  r.post('/promo/validate', authUser, (req, res) => {
    const result = promos.validate(req.body.code || '');
    res.json(result);
  });

  // ---- ORDERS ----
  // Создать заказ
  r.post('/orders/create', authUser, (req, res) => {
    try {
      const { package_id, payment_method, pubg_id, pubg_nick, custom_amount, promo_code } = req.body;
      const u = users.getOrCreate(req.userId);

      let amount, uc_amount, pkg = null;

      if (package_id) {
        pkg = packages.get(package_id);
        if (!pkg || !pkg.is_active) return res.status(404).json({ error: 'Пакет не найден' });
        amount    = pkg.price;
        uc_amount = pkg.uc_amount;
      } else if (custom_amount && parseFloat(custom_amount) >= 100) {
        amount    = Math.round(parseFloat(custom_amount));
        uc_amount = 0;
      } else {
        return res.status(400).json({ error: 'Укажите package_id или custom_amount >= 100' });
      }

      // VIP скидка
      if (u.vip_level > 0) {
        const vipInfo = vip.get(u.vip_level);
        if (vipInfo) amount = Math.round(amount * (1 - vipInfo.discount_percent / 100));
      }

      // Промокод
      if (promo_code) {
        const pr = promos.validate(promo_code);
        if (pr.valid) {
          promos.use(pr.promo.id);
          if (pr.promo.discount_type === 'percent')
            amount = Math.round(amount * (1 - pr.promo.discount_value / 100));
          else
            amount = Math.max(1, amount - pr.promo.discount_value);
        }
      }

      if (!payment_method || !['card','phone'].includes(payment_method))
        return res.status(400).json({ error: 'payment_method: card или phone' });

      const uuid = orders.create({
        user_id: req.userId,
        package_id: package_id || null,
        uc_amount,
        amount,
        payment_method,
        pubg_id:   pubg_id   || null,
        pubg_nick: pubg_nick || null,
      });

      res.json({ uuid, amount, uc_amount, payment: config.PAYMENT });
    } catch (e) {
      console.error('Create order error:', e);
      res.status(500).json({ error: e.message });
    }
  });

  // Отметить как оплаченный
  r.post('/orders/:uuid/paid', authUser, async (req, res) => {
    const order = orders.get(req.params.uuid);
    if (!order || order.user_id !== req.userId) return res.status(404).json({ error: 'Заказ не найден' });
    if (order.status !== 'pending_payment') return res.status(400).json({ error: 'Заказ уже обработан' });

    orders.setPaid(req.params.uuid);

    // Уведомляем администраторов через бота
    const u = users.get(order.user_id);
    for (const adminId of config.ADMIN_IDS) {
      try {
        const { Markup } = require('telegraf');
        await bot.telegram.sendMessage(adminId,
          `🔔 *НОВЫЙ ЧЕК!*\n\n👤 ${u?.first_name||'?'} (@${u?.username||'?'}) [${order.user_id}]\n💎 ${order.uc_amount > 0 ? order.uc_amount.toLocaleString('ru-RU') + ' UC' : 'Пополнение'}\n💰 ${order.amount.toLocaleString('ru-RU')} ₽\n💳 ${order.payment_method === 'card' ? 'Карта' : 'Телефон/СБП'}\n🎮 PUBG ID: ${order.pubg_id||'—'}\n📝 Ник: ${order.pubg_nick||'—'}`,
          {
            parse_mode: 'Markdown',
            reply_markup: {
              inline_keyboard: [[
                { text: '✅ Выдано!', callback_data: `admin_ok_${req.params.uuid}` },
                { text: '❌ Отклонить', callback_data: `admin_rej_${req.params.uuid}` },
              ]],
            },
          }
        );
      } catch (e) { console.error('Admin notify:', e.message); }
    }

    res.json({ ok: true });
  });

  // Статус заказа
  r.get('/orders/:uuid/status', authUser, (req, res) => {
    const order = orders.get(req.params.uuid);
    if (!order || order.user_id !== req.userId) return res.status(404).json({ error: 'Не найден' });
    res.json({ status: order.status, admin_comment: order.admin_comment });
  });

  // Участие в розыгрыше
  r.post('/giveaways/:id/join', authUser, (req, res) => {
    const u  = users.getOrCreate(req.userId);
    const g  = giveaways.get(req.params.id);
    if (!g || g.status !== 'active') return res.status(400).json({ error: 'Недоступно' });
    if (u.vip_points < g.ticket_cost_rs) return res.status(400).json({ error: 'Недостаточно RS' });

    const result = giveaways.join(req.params.id, req.userId);
    if (!result.ok) return res.status(400).json({ error: result.reason, ticket: result.ticket });

    require('../db').db.prepare('UPDATE users SET vip_points=vip_points-? WHERE telegram_id=?').run(g.ticket_cost_rs, req.userId);
    res.json({ ok: true, ticket: result.ticket });
  });

  r.get('/giveaways/:id/ticket', authUser, (req, res) => {
    res.json({ ticket: giveaways.myTicket(req.params.id, req.userId) });
  });

  // =============================================
  // ADMIN ENDPOINTS
  // =============================================

  // Статистика
  r.get('/admin/stats', authAdmin, (_, res) => {
    res.json({ users: users.stats(), orders: orders.stats() });
  });

  // Заказы на проверке
  r.get('/admin/pending-orders', authAdmin, (_, res) => {
    res.json(orders.pending());
  });

  r.get('/admin/all-orders', authAdmin, (_, res) => {
    res.json(orders.allOrders(200));
  });

  // Подтвердить заказ
  r.post('/admin/orders/:uuid/complete', authAdmin, async (req, res) => {
    const order = orders.get(req.params.uuid);
    if (!order) return res.status(404).json({ error: 'Не найден' });

    orders.complete(req.params.uuid);
    const pts    = Math.floor(order.amount * config.VIP_POINTS_PER_RUB);
    const newVip = users.addVipPoints(order.user_id, pts);
    users.addSpent(order.user_id, order.amount);

    try {
      let msg = `🎉 *UC выданы!*\n\n💎 ${order.uc_amount > 0 ? order.uc_amount.toLocaleString('ru-RU') + ' UC зачислены на ваш аккаунт PUBG!' : 'Баланс пополнен!'}\n💰 Оплачено: ${order.amount.toLocaleString('ru-RU')} ₽\n\n⭐ +${pts} VIP очков!`;
      if (newVip) msg += `\n🎊 *Вы достигли VIP Zone ${newVip}!* 👑`;
      await bot.telegram.sendMessage(order.user_id, msg, { parse_mode: 'Markdown' });
    } catch {}

    res.json({ ok: true });
  });

  // Отклонить заказ
  r.post('/admin/orders/:uuid/reject', authAdmin, async (req, res) => {
    const { reason } = req.body;
    const order = orders.get(req.params.uuid);
    if (!order) return res.status(404).json({ error: 'Не найден' });

    orders.reject(req.params.uuid, reason || 'Без причины');

    try {
      await bot.telegram.sendMessage(order.user_id,
        `❌ *Заказ отклонён*\n\n📝 Причина: ${reason || 'не указана'}\n\nОбратитесь в поддержку если считаете это ошибкой.`,
        { parse_mode: 'Markdown' }
      );
    } catch {}

    res.json({ ok: true });
  });

  // CRUD Пакеты
  r.get('/admin/packages',        authAdmin, (_, res) => res.json(packages.all(false)));
  r.post('/admin/packages',       authAdmin, (req, res) => { const r2 = packages.create(req.body); res.json({ ok: true, id: r2.lastInsertRowid }); });
  r.patch('/admin/packages/:id',  authAdmin, (req, res) => { packages.update(req.params.id, req.body); res.json({ ok: true }); });
  r.delete('/admin/packages/:id', authAdmin, (req, res) => { packages.delete(req.params.id); res.json({ ok: true }); });

  // Пользователи
  r.get('/admin/users',          authAdmin, (_, res) => res.json(users.all(500)));
  r.patch('/admin/users/:id',    authAdmin, (req, res) => {
    const id = parseInt(req.params.id);
    const { balance, vip_level, is_banned } = req.body;
    if (balance !== undefined) {
      const u = users.get(id);
      users.addBalance(id, balance - u.balance);
    }
    if (vip_level !== undefined) users.setVip(id, vip_level);
    if (is_banned === 1) users.ban(id);
    if (is_banned === 0) users.unban(id);
    res.json({ ok: true });
  });

  // VIP
  r.get('/admin/vip',           authAdmin, (_, res) => res.json(vip.all()));
  r.patch('/admin/vip/:level',  authAdmin, (req, res) => { vip.update(req.params.level, req.body); res.json({ ok: true }); });

  // Промокоды
  r.get('/admin/promos',        authAdmin, (_, res) => res.json(promos.all()));
  r.post('/admin/promos',       authAdmin, (req, res) => { const r2 = promos.create(req.body); res.json({ ok: true, id: r2.lastInsertRowid }); });
  r.delete('/admin/promos/:id', authAdmin, (req, res) => { promos.delete(req.params.id); res.json({ ok: true }); });

  // Розыгрыши
  r.get('/admin/giveaways',       authAdmin, (_, res) => {
    const { db } = require('../db');
    res.json(db.prepare('SELECT * FROM giveaways ORDER BY id DESC').all().map(g => ({
      ...g,
      participants_count: JSON.parse(g.participants_json||'[]').length,
    })));
  });
  r.post('/admin/giveaways',      authAdmin, (req, res) => { giveaways.create(req.body); res.json({ ok: true }); });
  r.patch('/admin/giveaways/:id', authAdmin, (req, res) => {
    const d = { ...req.body };
    delete d.participants_count;
    giveaways.update(req.params.id, d);
    res.json({ ok: true });
  });

  // Настройки
  r.get('/admin/settings',   authAdmin, (_, res) => res.json(settings.all()));
  r.patch('/admin/settings', authAdmin, (req, res) => {
    Object.entries(req.body).forEach(([k,v]) => settings.set(k,v));
    res.json({ ok: true });
  });

  // Рассылка через API
  r.post('/admin/broadcast', authAdmin, async (req, res) => {
    const { text } = req.body;
    if (!text) return res.status(400).json({ error: 'text required' });
    const all = users.all(10000);
    let ok = 0, fail = 0;
    for (const u of all) {
      try { await bot.telegram.sendMessage(u.telegram_id, text, { parse_mode: 'Markdown' }); ok++; await new Promise(r2=>setTimeout(r2,35)); }
      catch { fail++; }
    }
    res.json({ ok, fail });
  });

  return r;
};
