import crypto from 'node:crypto';

const KEY_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const USER_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';
const PASS_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%&*';

function randomFrom(chars, length) {
  let out = '';
  for (let i = 0; i < length; i++) out += chars[crypto.randomInt(chars.length)];
  return out;
}

export const genKey = (prefix) =>
  `${prefix}-${Array.from({ length: 4 }, () => randomFrom(KEY_CHARS, 5)).join('-')}`;

export const genUsername = () => `user_${randomFrom(USER_CHARS, 6)}`;

export const genPassword = (length = 14) => randomFrom(PASS_CHARS, length);

export const genToken = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [saltHex, hashHex] = stored.split(':');
  const calc = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
  return crypto.timingSafeEqual(calc, Buffer.from(hashHex, 'hex'));
}

export function safeEqual(a, b) {
  const A = Buffer.from(String(a));
  const B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
}
