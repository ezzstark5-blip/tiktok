import { config, requireAdminToken } from './config.js';
import express from 'express';
import { query, one, tx, initDb } from './db.js';
import { genKey, genUsername, genPassword, hashPassword, verifyPassword, safeEqual } from './util.js';

requireAdminToken();

const DAY = 86_400_000;
const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,32}$/;
const DUMMY_HASH = hashPassword('dummy'); // evita descobrir usuários pelo tempo de resposta
const now = () => Date.now();

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- queries ----------
const db = {
  userByName: (name) => one('SELECT * FROM users WHERE username = ?', [name]),
  keyGet: (key) => one('SELECT * FROM license_keys WHERE `key` = ?', [key]),
  setUser: (id, fields) => query('UPDATE users SET ? WHERE id = ?', [fields, id]),
};

// ---------- helpers ----------
const fail = (res, status, error) => res.status(status).json({ success: false, error });

const expiryFromDays = (days) => (days === 0 ? null : now() + days * DAY);

// Soma dias a partir do vencimento atual (ou de agora, se já venceu). 0 dias = vira vitalício.
function extendExpiry(current, days) {
  if (current === null || days === 0) return null;
  return Math.max(current, now()) + days * DAY;
}

function publicUser(u) {
  return {
    username: u.username,
    hwid: u.hwid ?? null,
    banned: !!u.banned,
    lifetime: u.expires_at === null,
    expires_at: u.expires_at,
    days_left: u.expires_at === null ? null : Math.max(0, Math.ceil((u.expires_at - now()) / DAY)),
    created_at: u.created_at,
    created_by: u.created_by,
    last_login: u.last_login,
  };
}

const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const isStr = (v, max = 256) => typeof v === 'string' && v.length > 0 && v.length <= max;
const normKey = (k) => k.trim().toUpperCase();

function validateCredentials(username, password) {
  if (!isStr(username) || !USERNAME_RE.test(username))
    return 'username inválido (3-32 caracteres: letras, números, _ . -)';
  if (!isStr(password, 128) || password.length < 6) return 'password deve ter de 6 a 128 caracteres';
  return null;
}

async function checkLogin(username, password) {
  const user = await db.userByName(username);
  const ok = verifyPassword(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, 'Usuário ou senha inválidos');
  return user;
}

// Trava a key dentro da transação e confere se pode ser usada
async function lockKey(q, key) {
  const [k] = await q('SELECT * FROM license_keys WHERE `key` = ? FOR UPDATE', [key]);
  if (!k) throw new HttpError(404, 'Key inválida');
  if (k.used_by) throw new HttpError(409, 'Key já foi usada');
  return k;
}

// Rate limit simples em memória (por IP + rota)
const hits = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const k = `${req.ip}|${req.path}`;
    const t = now();
    const e = hits.get(k);
    if (!e || t > e.reset) {
      hits.set(k, { n: 1, reset: t + windowMs });
      return next();
    }
    if (++e.n > max) return fail(res, 429, 'Muitas tentativas, tente novamente mais tarde');
    next();
  };
}
setInterval(() => {
  const t = now();
  for (const [k, e] of hits) if (t > e.reset) hits.delete(k);
}, 60_000).unref();

function adminAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token || !safeEqual(token, config.adminToken)) return fail(res, 401, 'Não autorizado');
  next();
}

async function loadUser(req, res, next) {
  const user = await db.userByName(req.params.username);
  if (!user) return fail(res, 404, 'Usuário não encontrado');
  req.user = user;
  next();
}

// ---------- app ----------
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

// Página inicial: só mostra que a API está no ar (o Render não exige interface)
app.get('/', (_req, res) =>
  res.json({
    success: true,
    name: 'API22',
    status: 'online',
    routes: ['GET /health', 'POST /api/login', 'POST /api/register', 'POST /api/redeem'],
  })
);

app.get('/health', async (_req, res) => {
  await query('SELECT 1');
  res.json({ success: true, status: 'ok', database: 'ok', bot: globalThis.botStatus ?? 'não usado', time: now() });
});

// ===== Rotas públicas (usadas pelo seu programa/cliente) =====

// Login com usuário e senha. hwid é opcional: no 1º login ele fica gravado e depois precisa bater.
app.post('/api/login', rateLimit(10, 60_000), async (req, res) => {
  const { username, password, hwid } = req.body ?? {};
  if (!isStr(username) || !isStr(password, 128)) return fail(res, 400, 'username e password são obrigatórios');
  if (hwid !== undefined && !isStr(hwid)) return fail(res, 400, 'hwid inválido');

  const user = await checkLogin(username, password);
  if (user.banned) return fail(res, 403, 'Usuário banido');
  if (user.expires_at !== null && user.expires_at <= now()) return fail(res, 403, 'Assinatura expirada');

  const update = { last_login: now() };
  if (hwid !== undefined) {
    if (!user.hwid) update.hwid = hwid;
    else if (user.hwid !== hwid) return fail(res, 403, 'HWID não corresponde a este usuário');
  }
  await db.setUser(user.id, update);
  res.json({ success: true, user: publicUser({ ...user, ...update }) });
});

// Cria uma conta resgatando uma key.
app.post('/api/register', rateLimit(5, 60_000), async (req, res) => {
  const { key, username, password } = req.body ?? {};
  if (!isStr(key, 64)) return fail(res, 400, 'key é obrigatória');
  const err = validateCredentials(username, password);
  if (err) return fail(res, 400, err);

  const hash = hashPassword(password);
  try {
    await tx(async (q) => {
      const k = await lockKey(q, normKey(key));
      await q('INSERT INTO users SET ?', [
        { username, password_hash: hash, expires_at: expiryFromDays(k.days), created_at: now(), created_by: `key:${k.key}` },
      ]);
      await q('UPDATE license_keys SET used_by = ?, used_at = ? WHERE `key` = ?', [username, now(), k.key]);
    });
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return fail(res, 409, 'Esse username já existe');
    throw e;
  }
  res.status(201).json({ success: true, user: publicUser(await db.userByName(username)) });
});

// Usuário existente resgata uma key para adicionar dias.
app.post('/api/redeem', rateLimit(5, 60_000), async (req, res) => {
  const { key, username, password } = req.body ?? {};
  if (!isStr(key, 64) || !isStr(username) || !isStr(password, 128))
    return fail(res, 400, 'key, username e password são obrigatórios');

  const user = await checkLogin(username, password);
  await tx(async (q) => {
    const k = await lockKey(q, normKey(key));
    const [cur] = await q('SELECT expires_at FROM users WHERE id = ? FOR UPDATE', [user.id]);
    await q('UPDATE users SET expires_at = ? WHERE id = ?', [extendExpiry(cur.expires_at, k.days), user.id]);
    await q('UPDATE license_keys SET used_by = ?, used_at = ? WHERE `key` = ?', [user.username, now(), k.key]);
  });
  res.json({ success: true, user: publicUser(await db.userByName(user.username)) });
});

// ===== Rotas de admin (usadas pelo bot) — header: Authorization: Bearer <ADMIN_TOKEN> =====
const admin = express.Router();
admin.use(adminAuth);

admin.get('/stats', async (_req, res) => {
  const stats = await one(
    `SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE banned = 0 AND (expires_at IS NULL OR expires_at > ?)) AS active_users,
      (SELECT COUNT(*) FROM users WHERE banned = 1) AS banned_users,
      (SELECT COUNT(*) FROM license_keys) AS \`keys\`,
      (SELECT COUNT(*) FROM license_keys WHERE used_by IS NULL) AS unused_keys`,
    [now()]
  );
  res.json({ success: true, stats });
});

// Gerar keys
admin.post('/keys', async (req, res) => {
  const { amount = 1, days, created_by = null } = req.body ?? {};
  if (!isInt(amount, 1, 100)) return fail(res, 400, 'amount deve ser de 1 a 100');
  if (!isInt(days, 0, 3650)) return fail(res, 400, 'days deve ser de 0 (vitalício) a 3650');

  const keys = Array.from({ length: amount }, () => genKey(config.keyPrefix));
  const t = now();
  await query('INSERT INTO license_keys (`key`, days, created_at, created_by) VALUES ?', [
    keys.map((k) => [k, days, t, created_by]),
  ]);
  res.status(201).json({ success: true, days, keys });
});

admin.get('/keys', async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 1000);
  const where = { unused: 'WHERE used_by IS NULL', used: 'WHERE used_by IS NOT NULL' }[req.query.status] ?? '';
  const keys = await query(`SELECT * FROM license_keys ${where} ORDER BY created_at DESC LIMIT ?`, [limit]);
  res.json({ success: true, keys });
});

admin.get('/keys/:key', async (req, res) => {
  const k = await db.keyGet(normKey(req.params.key));
  if (!k) return fail(res, 404, 'Key não encontrada');
  res.json({ success: true, key: k });
});

admin.delete('/keys/:key', async (req, res) => {
  const r = await query('DELETE FROM license_keys WHERE `key` = ?', [normKey(req.params.key)]);
  if (!r.affectedRows) return fail(res, 404, 'Key não encontrada');
  res.json({ success: true });
});

// Gerar usuário + senha (username/password opcionais: se não vierem, são gerados)
admin.post('/users', async (req, res) => {
  const { days, created_by = null } = req.body ?? {};
  const username = req.body?.username || genUsername();
  const password = req.body?.password || genPassword();
  if (!isInt(days, 0, 3650)) return fail(res, 400, 'days deve ser de 0 (vitalício) a 3650');
  const err = validateCredentials(username, password);
  if (err) return fail(res, 400, err);

  try {
    await query('INSERT INTO users SET ?', [
      { username, password_hash: hashPassword(password), expires_at: expiryFromDays(days), created_at: now(), created_by },
    ]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return fail(res, 409, 'Esse username já existe');
    throw e;
  }
  res.status(201).json({ success: true, password, user: publicUser(await db.userByName(username)) });
});

admin.get('/users', async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 1000);
  const users = await query('SELECT * FROM users ORDER BY created_at DESC LIMIT ?', [limit]);
  res.json({ success: true, users: users.map(publicUser) });
});

admin.get('/users/:username', loadUser, (req, res) => res.json({ success: true, user: publicUser(req.user) }));

admin.delete('/users/:username', loadUser, async (req, res) => {
  await query('DELETE FROM users WHERE id = ?', [req.user.id]);
  res.json({ success: true });
});

admin.post('/users/:username/reset-password', loadUser, async (req, res) => {
  const password = req.body?.password || genPassword();
  if (!isStr(password, 128) || password.length < 6) return fail(res, 400, 'password deve ter de 6 a 128 caracteres');
  await db.setUser(req.user.id, { password_hash: hashPassword(password) });
  res.json({ success: true, username: req.user.username, password });
});

admin.post('/users/:username/reset-hwid', loadUser, async (req, res) => {
  await db.setUser(req.user.id, { hwid: null });
  res.json({ success: true });
});

admin.post('/users/:username/ban', loadUser, async (req, res) => {
  const banned = req.body?.banned !== false;
  await db.setUser(req.user.id, { banned: banned ? 1 : 0 });
  res.json({ success: true, banned });
});

admin.post('/users/:username/add-days', loadUser, async (req, res) => {
  const { days } = req.body ?? {};
  if (!isInt(days, 0, 3650)) return fail(res, 400, 'days deve ser de 0 (vitalício) a 3650');
  await db.setUser(req.user.id, { expires_at: extendExpiry(req.user.expires_at, days) });
  res.json({ success: true, user: publicUser(await db.userByName(req.user.username)) });
});

app.use('/admin', admin);

app.use((_req, res) => fail(res, 404, 'Rota não encontrada'));
app.use((err, _req, res, _next) => {
  if (err instanceof HttpError) return fail(res, err.status, err.message);
  if (err.type === 'entity.parse.failed') return fail(res, 400, 'JSON inválido');
  console.error(err);
  fail(res, 500, 'Erro interno');
});

// ---------- start ----------
// Abre a porta primeiro (o Render exige) e depois conecta no banco, tentando de novo se falhar.
app.listen(config.port, config.host, () => {
  const pub = process.env.RENDER_EXTERNAL_URL;
  console.log(`API escutando em ${config.host}:${config.port}${pub ? ` — pública em ${pub}` : ''}`);
});

async function connectDb(attempt = 1) {
  try {
    await initDb();
    console.log(`Banco conectado: ${config.db.host}/${config.db.database}`);
  } catch (e) {
    console.error(`Não consegui conectar no banco (tentativa ${attempt}): ${e.message}`);
    setTimeout(() => connectDb(attempt + 1), Math.min(30_000, attempt * 5_000));
  }
}
connectDb();

// ---------- bot junto (RUN_BOT=1) ----------
// Fica aqui para funcionar com qualquer Start Command (npm start, node src/server.js ou node src/index.js).
const runBot = ['1', 'true', 'sim', 'yes'].includes(String(process.env.RUN_BOT || '').trim().toLowerCase());
if (!runBot) {
  globalThis.botStatus = 'desligado (RUN_BOT não está como 1)';
} else if (!process.env.DISCORD_TOKEN) {
  globalThis.botStatus = 'erro: DISCORD_TOKEN não definido';
  console.error('RUN_BOT=1, mas DISCORD_TOKEN não foi definido: o bot não vai ligar (a API continua).');
} else {
  globalThis.botStatus = 'conectando';
  import('./bot.js').catch((e) => {
    globalThis.botStatus = `erro ao iniciar: ${e.message}`;
    console.error('Erro ao iniciar o bot:', e);
  });
}
