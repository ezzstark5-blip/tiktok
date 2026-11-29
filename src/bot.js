import { config, requireAdminToken } from './config.js';
import {
  Client,
  GatewayIntentBits,
  SlashCommandBuilder,
  PermissionFlagsBits,
  EmbedBuilder,
  AttachmentBuilder,
  MessageFlags,
  InteractionContextType,
} from 'discord.js';

requireAdminToken();
if (!config.discordToken) {
  console.error('DISCORD_TOKEN ausente no .env');
  process.exit(1);
}

// ---------- cliente da API ----------
async function api(method, path, body) {
  let res;
  try {
    res = await fetch(config.apiUrl + path, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.adminToken}` },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(`Não consegui falar com a API em ${config.apiUrl}. Ela está rodando?`);
  }
  const data = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
  if (!res.ok || !data.success) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
const u = (name) => `/admin/users/${encodeURIComponent(name)}`;

// ---------- formatação ----------
const ts = (ms) => (ms ? `<t:${Math.floor(ms / 1000)}:f> (<t:${Math.floor(ms / 1000)}:R>)` : '—');
const expiry = (user) => (user.lifetime ? 'Vitalício' : ts(user.expires_at));
const daysLabel = (d) => (d === 0 ? 'Vitalício' : `${d} dia(s)`);

function userEmbed(user, title = 'Usuário', password) {
  const e = new EmbedBuilder()
    .setTitle(title)
    .setColor(user.banned ? 0xe5484d : 0x3fb950)
    .addFields(
      { name: 'Usuário', value: `\`${user.username}\``, inline: true },
      { name: 'Expira', value: expiry(user), inline: true },
      { name: 'Status', value: user.banned ? 'Banido' : 'Ativo', inline: true },
      { name: 'HWID', value: user.hwid ? `\`${user.hwid}\`` : 'Não vinculado', inline: false },
      { name: 'Último login', value: ts(user.last_login), inline: true },
      { name: 'Criado', value: ts(user.created_at), inline: true }
    );
  if (password) e.spliceFields(1, 0, { name: 'Senha', value: `||\`${password}\`||`, inline: true });
  return e;
}

// ---------- comandos ----------
const userOpt = (o) => o.setName('usuario').setDescription('Nome do usuário').setRequired(true);
const daysOpt = (o, desc = 'Dias de acesso (0 = vitalício)') =>
  o.setName('dias').setDescription(desc).setRequired(true).setMinValue(0).setMaxValue(3650);

const commands = [
  {
    data: new SlashCommandBuilder()
      .setName('gerarkey')
      .setDescription('Gera keys de acesso')
      .addIntegerOption((o) => daysOpt(o))
      .addIntegerOption((o) =>
        o.setName('quantidade').setDescription('Quantas keys (1-100)').setMinValue(1).setMaxValue(100)
      ),
    async run(i) {
      const days = i.options.getInteger('dias', true);
      const amount = i.options.getInteger('quantidade') ?? 1;
      const { keys } = await api('POST', '/admin/keys', { days, amount, created_by: `discord:${i.user.id}` });
      const head = `**${keys.length} key(s) gerada(s)** — ${daysLabel(days)}`;
      if (keys.length <= 10) return i.editReply(`${head}\n\`\`\`\n${keys.join('\n')}\n\`\`\``);
      const file = new AttachmentBuilder(Buffer.from(keys.join('\n')), { name: `keys-${days}d.txt` });
      return i.editReply({ content: head, files: [file] });
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('gerarusuario')
      .setDescription('Cria um usuário com senha (gerados automaticamente se não informar)')
      .addIntegerOption((o) => daysOpt(o))
      .addStringOption((o) => o.setName('usuario').setDescription('Nome (opcional)').setMinLength(3).setMaxLength(32))
      .addStringOption((o) => o.setName('senha').setDescription('Senha (opcional)').setMinLength(6).setMaxLength(128)),
    async run(i) {
      const { user, password } = await api('POST', '/admin/users', {
        days: i.options.getInteger('dias', true),
        username: i.options.getString('usuario') ?? undefined,
        password: i.options.getString('senha') ?? undefined,
        created_by: `discord:${i.user.id}`,
      });
      return i.editReply({
        content: `\`\`\`\nUsuário: ${user.username}\nSenha:   ${password}\n\`\`\``,
        embeds: [userEmbed(user, 'Usuário criado', password)],
      });
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('info')
      .setDescription('Mostra informações de um usuário')
      .addStringOption(userOpt),
    async run(i) {
      const { user } = await api('GET', u(i.options.getString('usuario', true)));
      return i.editReply({ embeds: [userEmbed(user)] });
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('resetsenha')
      .setDescription('Gera uma nova senha para o usuário')
      .addStringOption(userOpt),
    async run(i) {
      const { username, password } = await api('POST', `${u(i.options.getString('usuario', true))}/reset-password`);
      return i.editReply(`Nova senha de \`${username}\`:\n\`\`\`\n${password}\n\`\`\``);
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('resethwid')
      .setDescription('Desvincula o HWID do usuário')
      .addStringOption(userOpt),
    async run(i) {
      const name = i.options.getString('usuario', true);
      await api('POST', `${u(name)}/reset-hwid`);
      return i.editReply(`HWID de \`${name}\` resetado.`);
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('banir')
      .setDescription('Bane ou desbane um usuário')
      .addStringOption(userOpt)
      .addBooleanOption((o) => o.setName('banido').setDescription('true = banir, false = desbanir (padrão: true)')),
    async run(i) {
      const name = i.options.getString('usuario', true);
      const { banned } = await api('POST', `${u(name)}/ban`, { banned: i.options.getBoolean('banido') ?? true });
      return i.editReply(`\`${name}\` ${banned ? 'foi banido' : 'foi desbanido'}.`);
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('adicionardias')
      .setDescription('Adiciona dias ao usuário (0 = tornar vitalício)')
      .addStringOption(userOpt)
      .addIntegerOption((o) => daysOpt(o, 'Dias a adicionar (0 = vitalício)')),
    async run(i) {
      const { user } = await api('POST', `${u(i.options.getString('usuario', true))}/add-days`, {
        days: i.options.getInteger('dias', true),
      });
      return i.editReply({ embeds: [userEmbed(user, 'Dias atualizados')] });
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('deletarusuario')
      .setDescription('Apaga um usuário')
      .addStringOption(userOpt),
    async run(i) {
      const name = i.options.getString('usuario', true);
      await api('DELETE', u(name));
      return i.editReply(`Usuário \`${name}\` apagado.`);
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('deletarkey')
      .setDescription('Apaga uma key')
      .addStringOption((o) => o.setName('key').setDescription('A key').setRequired(true)),
    async run(i) {
      const key = i.options.getString('key', true).trim();
      await api('DELETE', `/admin/keys/${encodeURIComponent(key)}`);
      return i.editReply(`Key \`${key}\` apagada.`);
    },
  },
  {
    data: new SlashCommandBuilder()
      .setName('keys')
      .setDescription('Lista keys')
      .addStringOption((o) =>
        o
          .setName('status')
          .setDescription('Filtro')
          .addChoices(
            { name: 'Não usadas', value: 'unused' },
            { name: 'Usadas', value: 'used' },
            { name: 'Todas', value: 'all' }
          )
      ),
    async run(i) {
      const status = i.options.getString('status') ?? 'unused';
      const { keys } = await api('GET', `/admin/keys?status=${status}&limit=1000`);
      if (!keys.length) return i.editReply('Nenhuma key encontrada.');
      const lines = keys.map(
        (k) => `${k.key}  ${daysLabel(k.days)}${k.used_by ? `  usada por ${k.used_by}` : ''}`
      );
      const file = new AttachmentBuilder(Buffer.from(lines.join('\n')), { name: `keys-${status}.txt` });
      return i.editReply({ content: `**${keys.length} key(s)**`, files: [file] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('usuarios').setDescription('Lista os usuários'),
    async run(i) {
      const { users } = await api('GET', '/admin/users?limit=1000');
      if (!users.length) return i.editReply('Nenhum usuário.');
      const lines = users.map(
        (x) =>
          `${x.username.padEnd(32)} ${(x.lifetime ? 'vitalício' : `${x.days_left}d`).padEnd(10)} ${x.banned ? 'BANIDO' : ''}`
      );
      const file = new AttachmentBuilder(Buffer.from(lines.join('\n')), { name: 'usuarios.txt' });
      return i.editReply({ content: `**${users.length} usuário(s)**`, files: [file] });
    },
  },
  {
    data: new SlashCommandBuilder().setName('stats').setDescription('Resumo da API'),
    async run(i) {
      const { stats: s } = await api('GET', '/admin/stats');
      const e = new EmbedBuilder()
        .setTitle('Estatísticas')
        .setColor(0x5865f2)
        .addFields(
          { name: 'Usuários', value: String(s.users), inline: true },
          { name: 'Ativos', value: String(s.active_users), inline: true },
          { name: 'Banidos', value: String(s.banned_users), inline: true },
          { name: 'Keys', value: String(s.keys), inline: true },
          { name: 'Keys livres', value: String(s.unused_keys), inline: true }
        );
      return i.editReply({ embeds: [e] });
    },
  },
];

for (const c of commands)
  c.data.setDefaultMemberPermissions(PermissionFlagsBits.Administrator).setContexts(InteractionContextType.Guild);
const byName = new Map(commands.map((c) => [c.data.name, c]));

// ---------- permissões ----------
function isAllowed(i) {
  if (config.adminUserIds.includes(i.user.id)) return true;
  if (config.adminRoleId && i.member?.roles?.cache?.has(config.adminRoleId)) return true;
  if (!config.adminUserIds.length && !config.adminRoleId)
    return i.memberPermissions?.has(PermissionFlagsBits.Administrator) ?? false;
  return false;
}

// ---------- bot ----------
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once('clientReady', async () => {
  globalThis.botStatus = `online como ${client.user.tag}`;
  console.log(`Bot online como ${client.user.tag} (API: ${config.apiUrl})`);
  try {
    const body = commands.map((c) => c.data.toJSON());
    if (config.guildId) {
      const guild = await client.guilds.fetch(config.guildId);
      await guild.commands.set(body);
      console.log(`Comandos registrados no servidor ${guild.name}`);
    } else {
      await client.application.commands.set(body);
      console.log('Comandos globais registrados (podem demorar até 1h para aparecer)');
    }
  } catch (e) {
    console.error('Não consegui registrar os comandos (confira DISCORD_GUILD_ID e se o bot está no servidor):', e.message);
  }
});

client.on('interactionCreate', async (i) => {
  if (!i.isChatInputCommand()) return;
  const cmd = byName.get(i.commandName);
  if (!cmd) return;

  if (!isAllowed(i)) {
    return i.reply({ content: 'Você não tem permissão para usar este comando.', flags: MessageFlags.Ephemeral });
  }

  // Todas as respostas são privadas (só quem usou o comando vê)
  try {
    await i.deferReply({ flags: MessageFlags.Ephemeral });
  } catch {
    return; // interação expirou ou já foi respondida (ex.: outro bot ligado com o mesmo token)
  }
  try {
    await cmd.run(i);
  } catch (err) {
    await i.editReply(`❌ ${err.message}`).catch(() => {});
  }
});

// Erros do bot só aparecem no log: não derrubam a API quando rodam juntos
client.on('error', (e) => console.error('Erro no bot:', e.message));
client.on('shardDisconnect', (ev) => console.warn(`Bot desconectado do Discord (código ${ev.code})`));
client.rest.on('rateLimited', (info) =>
  console.warn(`Discord limitou as requisições: ${info.method} ${info.route}, espera ${info.timeToReset}ms`)
);

// Testa se o Discord aceita conexões deste servidor antes de logar.
// Em hospedagens grátis (IP compartilhado) o Discord às vezes bloqueia o IP com 429 e o login trava sem erro.
async function checkDiscord() {
  try {
    const r = await fetch('https://discord.com/api/v10/gateway/bot', {
      headers: { authorization: `Bot ${config.discordToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (r.ok) return console.log('Discord acessível, logando o bot...');
    const body = (await r.text()).slice(0, 200);
    const msg =
      r.status === 401
        ? 'token do Discord inválido (DISCORD_TOKEN)'
        : r.status === 429
          ? `Discord bloqueou temporariamente o IP deste servidor (429). retry-after=${r.headers.get('retry-after')}s`
          : `Discord respondeu HTTP ${r.status}`;
    globalThis.botStatus = `erro: ${msg}`;
    console.error(`[bot] ${msg} — ${body}`);
  } catch (e) {
    globalThis.botStatus = `erro: não consegui acessar o Discord (${e.message})`;
    console.error('[bot] Não consegui acessar o Discord:', e.message);
  }
}

await checkDiscord();

// Se não ficar pronto em 90s, deixa isso visível no /health
setTimeout(() => {
  if (!client.isReady() && globalThis.botStatus === 'conectando')
    globalThis.botStatus = 'travado conectando no Discord (veja o log do Render)';
}, 90_000).unref();

client.login(config.discordToken).catch((e) => {
  globalThis.botStatus = `erro ao logar: ${e.message}`;
  console.error('Não consegui logar o bot no Discord:', e.message);
});
