// Cria o .env com um ADMIN_TOKEN aleatório (não sobrescreve um .env existente).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { genToken } from './util.js';

const root = join(import.meta.dirname, '..');
const envPath = join(root, '.env');

if (existsSync(envPath)) {
  console.log('.env já existe — nada foi alterado.');
} else {
  const template = readFileSync(join(root, '.env.example'), 'utf8');
  writeFileSync(envPath, template.replace(/^ADMIN_TOKEN=.*$/m, `ADMIN_TOKEN=${genToken()}`));
  console.log('.env criado com ADMIN_TOKEN aleatório. Agora preencha DISCORD_TOKEN e DISCORD_GUILD_ID.');
}
