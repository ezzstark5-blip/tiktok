import { join } from 'node:path';
import { existsSync } from 'node:fs';

export const ROOT = join(import.meta.dirname, '..');

const envFile = join(ROOT, '.env');
const hasEnvFile = existsSync(envFile);
if (hasEnvFile) process.loadEnvFile(envFile);

const env = process.env;

export const config = {
  // API
  // Hospedado (Render etc., sem .env): escuta em 0.0.0.0 para aceitar conexões de fora.
  // No PC (com .env): só localhost.
  // No Render o HOST é ignorado: tem que ser 0.0.0.0, senão o Render não acha a porta.
  host: env.RENDER ? '0.0.0.0' : env.HOST || (hasEnvFile ? '127.0.0.1' : '0.0.0.0'),
  port: Number(env.PORT || 3000),
  adminToken: env.ADMIN_TOKEN || '',
  keyPrefix: (env.KEY_PREFIX || 'KEY').toUpperCase(),
  db: {
    host: env.DB_HOST || '',
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || '',
    password: env.DB_PASSWORD || '',
    database: env.DB_NAME || 'defaultdb',
    caCert: join(ROOT, env.DB_CA_CERT || 'ca.pem'),
  },

  // Bot
  apiUrl: (env.API_URL || `http://127.0.0.1:${env.PORT || 3000}`).replace(/\/+$/, ''),
  discordToken: env.DISCORD_TOKEN || '',
  guildId: env.DISCORD_GUILD_ID || '',
  adminRoleId: env.ADMIN_ROLE_ID || '',
  adminUserIds: (env.ADMIN_USER_IDS || '').split(',').map((s) => s.trim()).filter(Boolean),
};

export function requireAdminToken() {
  if (config.adminToken.length < 24) {
    console.error(
      'ADMIN_TOKEN ausente ou curto demais (mínimo 24 caracteres). ' +
        'No PC: defina no .env. No Render: crie em Environment com o mesmo valor do .env.'
    );
    process.exit(1);
  }
}
