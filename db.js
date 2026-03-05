// =============================================
// db.js — SQLite база данных
// =============================================
require('dotenv').config();
const Database = require('better-sqlite3');
const path     = require('path');
const fs       = require('fs');
const config   = require('./config');

const dbDir = path.dirname(config.DB_PATH);
if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

const db = new Database(config.DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// =============================================
// СОЗДАНИЕ ТАБЛИЦ
// =============================================
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id INTEGER UNIQUE NOT NULL,
    username    TEXT,
    first_name  TEXT,
    last_name   TEXT,
    balance     REAL    DEFAULT 0,
    vip_level   INTEGER DEFAULT 0,
    vip_points  REAL    DEFAULT 0,
    total_spent REAL    DEFAULT 0,
    ref_code    TEXT    UNIQUE,
    referred_by INTEGER,
    is_banned   INTEGER DEFAULT 0,
    created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_active DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS packages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    uc_amount  INTEGER NOT NULL,
    price      REAL NOT NULL,
    bonus_uc   INTEGER DEFAULT 0,
    is_popular INTEGER DEFAULT 0,
    is_active  INTEGER DEFAULT 1,
    sort_order INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS orders (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    uuid           TEXT UNIQUE NOT NULL,
    user_id        INTEGER NOT NULL,
    package_id     INTEGER,
    uc_amount      INTEGER NOT NULL,
    amount         REAL NOT NULL,
    payment_method TEXT NOT NULL,
    pubg_id        TEXT,
    pubg_nick      TEXT,
    status         TEXT DEFAULT 'pending_payment',
    payment_proof  TEXT,
    admin_comment  TEXT,
    created_at     DATETIME DEFAULT CURRENT_TIMESTAMP,
    paid_at        DATETIME,
    completed_at   DATETIME,
    FOREIGN KEY (user_id) REFERENCES users(telegram_id)
  );

  CREATE TABLE IF NOT EXISTS vip_levels (
    level             INTEGER PRIMARY KEY,
    name              TEXT NOT NULL,
    required_points   REAL NOT NULL,
    discount_percent  REAL DEFAULT 0,
    privileges        TEXT DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS giveaways (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    title            TEXT NOT NULL,
    uc_amount        INTEGER NOT NULL,
    ticket_cost_rs   REAL DEFAULT 3,
    end_time         DATETIME NOT NULL,
    status           TEXT DEFAULT 'active',
    winner_id        INTEGER,
    participants_json TEXT DEFAULT '[]'
  );

  CREATE TABLE IF NOT EXISTS promo_codes (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    code           TEXT UNIQUE NOT NULL,
    discount_type  TEXT DEFAULT 'percent',
    discount_value REAL NOT NULL,
    max_uses       INTEGER DEFAULT 100,
    used_count     INTEGER DEFAULT 0,
    expires_at     DATETIME,
    is_active      INTEGER DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS announcements (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    text       TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// =============================================
// НАЧАЛЬНЫЕ ДАННЫЕ
// =============================================
function seed() {
  // Пакеты UC
  if (!db.prepare('SELECT 1 FROM packages LIMIT 1').get()) {
    const ins = db.prepare(`INSERT INTO packages (name,uc_amount,price,bonus_uc,is_popular,sort_order) VALUES (?,?,?,?,?,?)`);
    [
      ['60 UC',   60,   77,   0, 0, 1],
      ['325 UC',  325,  389,  25, 0, 2],
      ['660 UC',  660,  759,  60, 0, 3],
      ['1800 UC', 1800, 1990, 180,1, 4],
      ['3850 UC', 3850, 3990, 350,0, 5],
      ['8100 UC', 8100, 7890, 810,1, 6],
    ].forEach(r => ins.run(...r));
  }

  // VIP уровни
  if (!db.prepare('SELECT 1 FROM vip_levels LIMIT 1').get()) {
    const ins = db.prepare(`INSERT INTO vip_levels (level,name,required_points,discount_percent,privileges) VALUES (?,?,?,?,?)`);
    [
      [1,'VIP Zone 1',10,  2, 'Скидка 2%|Промокоды VIP|Ранний доступ к акциям'],
      [2,'VIP Zone 2',30,  3, 'Скидка 3%|Партнёрские покупки|Подарки'],
      [3,'VIP Zone 3',70,  5, 'Скидка 5%|Приоритетная поддержка|VIP чат'],
      [4,'VIP Zone 4',150, 7, 'Скидка 7%|Эксклюзивные розыгрыши|Бонус 5% UC'],
      [5,'VIP Zone 5',300, 10,'Скидка 10%|Персональный менеджер|Бонус 10% UC'],
      [6,'VIP Zone 6',500, 12,'Скидка 12%|VIP-лаунж|Бонус 15% UC'],
      [7,'VIP Zone 7',750, 15,'Скидка 15%|Прямая связь с менеджером|Бонус 20% UC'],
      [8,'VIP Zone 8',1200,18,'Скидка 18%|Любые привилегии по запросу|Бонус 25% UC'],
      [9,'VIP Zone 9',2000,20,'Скидка 20%|Максимальные привилегии|Бонус 30% UC'],
    ].forEach(r => ins.run(...r));
  }

  // Дефолтные настройки
  const def = {
    bot_name:        'TATI UC Store',
    support_username:'@tati_support',
    channel_username':'@tati_channel',
    welcome_msg:     'Добро пожаловать в TATI UC Store! 🎮\n\nПродаём UC для PUBG Mobile 24/7 💎',
    admin_password:  'admin123',
    rules:           'После оплаты отправьте чек администратору. UC зачисляются в течение 15 минут.',
  };
  const upsert = db.prepare(`INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)`);
  Object.entries(def).forEach(([k,v]) => upsert.run(k,v));

  // Тестовый розыгрыш
  if (!db.prepare('SELECT 1 FROM giveaways LIMIT 1').get()) {
    db.prepare(`INSERT INTO giveaways (title,uc_amount,ticket_cost_rs,end_time) VALUES (?,?,?,?)`).run(
      'Розыгрыш 300.000 UC', 300000, 3,
      new Date(Date.now() + 7*24*60*60*1000).toISOString()
    );
  }
}
seed();

// =============================================
// USERS
// =============================================
const users = {
  getOrCreate(tid, data={}) {
    let u = db.prepare('SELECT * FROM users WHERE telegram_id=?').get(tid);
    if (!u) {
      const ref = Math.random().toString(36).slice(2,8).toUpperCase();
      db.prepare(`INSERT INTO users (telegram_id,username,first_name,last_name,ref_code,referred_by)
                  VALUES (?,?,?,?,?,?)`).run(
        tid, data.username||null, data.first_name||null,
        data.last_name||null, ref, data.referred_by||null
      );
      u = db.prepare('SELECT * FROM users WHERE telegram_id=?').get(tid);
    } else {
      db.prepare(`UPDATE users SET username=?,first_name=?,last_name=?,last_active=CURRENT_TIMESTAMP WHERE telegram_id=?`)
        .run(data.username||u.username, data.first_name||u.first_name, data.last_name||u.last_name, tid);
    }
    return u;
  },
  get:  tid => db.prepare('SELECT * FROM users WHERE telegram_id=?').get(tid),
  all:  (limit=200,offset=0) => db.prepare('SELECT * FROM users ORDER BY created_at DESC LIMIT ? OFFSET ?').all(limit,offset),
  addBalance:  (tid,amt) => db.prepare('UPDATE users SET balance=balance+? WHERE telegram_id=?').run(amt,tid),
  setBalance:  (tid,val) => db.prepare('UPDATE users SET balance=? WHERE telegram_id=?').run(val,tid),
  setVip:      (tid,lvl) => db.prepare('UPDATE users SET vip_level=? WHERE telegram_id=?').run(lvl,tid),
  ban:         tid => db.prepare('UPDATE users SET is_banned=1 WHERE telegram_id=?').run(tid),
  unban:       tid => db.prepare('UPDATE users SET is_banned=0 WHERE telegram_id=?').run(tid),
  addVipPoints(tid, pts) {
    db.prepare('UPDATE users SET vip_points=vip_points+? WHERE telegram_id=?').run(pts,tid);
    const u = users.get(tid);
    const next = db.prepare('SELECT * FROM vip_levels WHERE level=?').get(u.vip_level+1);
    if (next && u.vip_points >= next.required_points) {
      users.setVip(tid, next.level);
      return next.level;
    }
    return null;
  },
  addSpent: (tid,amt) => db.prepare('UPDATE users SET total_spent=total_spent+? WHERE telegram_id=?').run(amt,tid),
  stats() {
    return {
      total:        db.prepare('SELECT COUNT(*) c FROM users').get().c,
      active_today: db.prepare("SELECT COUNT(*) c FROM users WHERE last_active>=datetime('now','-1 day')").get().c,
      banned:       db.prepare('SELECT COUNT(*) c FROM users WHERE is_banned=1').get().c,
    };
  },
};

// =============================================
// PACKAGES
// =============================================
const packages = {
  all:    (activeOnly=true) => db.prepare(`SELECT * FROM packages ${activeOnly?'WHERE is_active=1':''} ORDER BY sort_order`).all(),
  get:    id => db.prepare('SELECT * FROM packages WHERE id=?').get(id),
  create: d => db.prepare(`INSERT INTO packages (name,uc_amount,price,bonus_uc,is_popular,is_active,sort_order) VALUES (?,?,?,?,?,?,?)`).run(d.name,d.uc_amount,d.price,d.bonus_uc||0,d.is_popular||0,d.is_active!==false?1:0,d.sort_order||0),
  update: (id,d) => { const f=Object.keys(d).map(k=>`${k}=?`).join(','); db.prepare(`UPDATE packages SET ${f} WHERE id=?`).run(...Object.values(d),id); },
  delete: id => db.prepare('DELETE FROM packages WHERE id=?').run(id),
};

// =============================================
// ORDERS
// =============================================
const { v4: uuidv4 } = require('uuid');
const orders = {
  create(d) {
    const uuid = uuidv4();
    db.prepare(`INSERT INTO orders (uuid,user_id,package_id,uc_amount,amount,payment_method,pubg_id,pubg_nick,status)
                VALUES (?,?,?,?,?,?,?,?,'pending_payment')`).run(
      uuid, d.user_id, d.package_id||null, d.uc_amount, d.amount,
      d.payment_method, d.pubg_id||null, d.pubg_nick||null
    );
    return uuid;
  },
  get:     uuid => db.prepare('SELECT * FROM orders WHERE uuid=?').get(uuid),
  getById: id   => db.prepare('SELECT * FROM orders WHERE id=?').get(id),
  userOrders: (uid,limit=20) => db.prepare(`
    SELECT o.*,p.name pkg_name FROM orders o
    LEFT JOIN packages p ON o.package_id=p.id
    WHERE o.user_id=? ORDER BY o.created_at DESC LIMIT ?`).all(uid,limit),
  pending: () => db.prepare("SELECT o.*,u.first_name,u.username FROM orders o JOIN users u ON o.user_id=u.telegram_id WHERE o.status='pending_check' ORDER BY o.paid_at").all(),
  allOrders:(limit=100) => db.prepare("SELECT o.*,u.first_name,u.username FROM orders o JOIN users u ON o.user_id=u.telegram_id ORDER BY o.created_at DESC LIMIT ?").all(limit),
  setStatus: (uuid,status,comment='') => db.prepare("UPDATE orders SET status=?,admin_comment=? WHERE uuid=?").run(status,comment,uuid),
  setPaid:   uuid => db.prepare("UPDATE orders SET status='pending_check',paid_at=CURRENT_TIMESTAMP WHERE uuid=?").run(uuid),
  complete:  uuid => db.prepare("UPDATE orders SET status='completed',completed_at=CURRENT_TIMESTAMP WHERE uuid=?").run(uuid),
  reject:    (uuid,reason) => db.prepare("UPDATE orders SET status='rejected',admin_comment=? WHERE uuid=?").run(reason,uuid),
  stats() {
    return {
      total:     db.prepare('SELECT COUNT(*) c FROM orders').get().c,
      pending:   db.prepare("SELECT COUNT(*) c FROM orders WHERE status='pending_check'").get().c,
      completed: db.prepare("SELECT COUNT(*) c FROM orders WHERE status='completed'").get().c,
      revenue:   db.prepare("SELECT COALESCE(SUM(amount),0) s FROM orders WHERE status='completed'").get().s,
      today_rev: db.prepare("SELECT COALESCE(SUM(amount),0) s FROM orders WHERE status='completed' AND DATE(completed_at)=DATE('now')").get().s,
    };
  },
};

// =============================================
// GIVEAWAYS
// =============================================
const giveaways = {
  active: () => db.prepare("SELECT * FROM giveaways WHERE status='active' AND end_time>datetime('now')").all(),
  get:    id  => db.prepare('SELECT * FROM giveaways WHERE id=?').get(id),
  join(id, userId) {
    const g = giveaways.get(id);
    if (!g) return { ok:false, reason:'not_found' };
    let parts = JSON.parse(g.participants_json||'[]');
    if (parts.find(p=>p.uid===userId)) return { ok:false, reason:'already', ticket: parts.find(p=>p.uid===userId).ticket };
    const ticket = parts.length + 1;
    parts.push({ uid: userId, ticket });
    db.prepare('UPDATE giveaways SET participants_json=? WHERE id=?').run(JSON.stringify(parts), id);
    return { ok:true, ticket };
  },
  myTicket(id, userId) {
    const g = giveaways.get(id);
    if (!g) return null;
    return JSON.parse(g.participants_json||'[]').find(p=>p.uid===userId)||null;
  },
  count:  id => { const g=giveaways.get(id); return g?JSON.parse(g.participants_json||'[]').length:0; },
  update: (id,d) => { const f=Object.keys(d).map(k=>`${k}=?`).join(','); db.prepare(`UPDATE giveaways SET ${f} WHERE id=?`).run(...Object.values(d),id); },
  create: d => db.prepare(`INSERT INTO giveaways (title,uc_amount,ticket_cost_rs,end_time) VALUES (?,?,?,?)`).run(d.title,d.uc_amount,d.ticket_cost_rs||3,d.end_time),
};

// =============================================
// PROMO CODES
// =============================================
const promos = {
  validate(code) {
    const p = db.prepare("SELECT * FROM promo_codes WHERE code=? AND is_active=1").get(code.toUpperCase());
    if (!p) return { valid:false, reason:'not_found' };
    if (p.expires_at && new Date(p.expires_at)<new Date()) return { valid:false, reason:'expired' };
    if (p.used_count >= p.max_uses) return { valid:false, reason:'limit' };
    return { valid:true, promo:p };
  },
  use:    id => db.prepare('UPDATE promo_codes SET used_count=used_count+1 WHERE id=?').run(id),
  all:    ()  => db.prepare('SELECT * FROM promo_codes ORDER BY id DESC').all(),
  create: d   => db.prepare(`INSERT INTO promo_codes (code,discount_type,discount_value,max_uses,expires_at) VALUES (?,?,?,?,?)`).run(d.code.toUpperCase(),d.discount_type||'percent',d.discount_value,d.max_uses||100,d.expires_at||null),
  delete: id  => db.prepare('DELETE FROM promo_codes WHERE id=?').run(id),
};

// =============================================
// SETTINGS
// =============================================
const settings = {
  get:    k   => { const r=db.prepare('SELECT value FROM settings WHERE key=?').get(k); return r?r.value:null; },
  set:    (k,v) => db.prepare(`INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES (?,?,CURRENT_TIMESTAMP)`).run(k,String(v)),
  all:    ()  => { const rows=db.prepare('SELECT * FROM settings').all(); return rows.reduce((a,r)=>({...a,[r.key]:r.value}),{}); },
};

// =============================================
// VIP
// =============================================
const vip = {
  all:    ()  => db.prepare('SELECT * FROM vip_levels ORDER BY level').all(),
  get:    lvl => db.prepare('SELECT * FROM vip_levels WHERE level=?').get(lvl),
  update: (lvl,d) => { const f=Object.keys(d).map(k=>`${k}=?`).join(','); db.prepare(`UPDATE vip_levels SET ${f} WHERE level=?`).run(...Object.values(d),lvl); },
};

module.exports = { db, users, packages, orders, giveaways, promos, settings, vip };
