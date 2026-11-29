// Cria as tabelas no MySQL (se não existirem) e mostra a estrutura delas.
// Uso: npm run db
import { initDb, query, pool } from './db.js';

try {
  await initDb();
  for (const table of ['users', 'license_keys']) {
    const cols = await query(`SHOW FULL COLUMNS FROM ${table}`);
    console.log(`\nTabela ${table}`);
    console.table(cols.map((c) => ({ coluna: c.Field, tipo: c.Type, nulo: c.Null, chave: c.Key, padrao: c.Default })));
  }
  const [{ users }] = await query('SELECT COUNT(*) AS users FROM users');
  const [{ keys }] = await query('SELECT COUNT(*) AS `keys` FROM license_keys');
  console.log(`\nOK: ${users} usuário(s), ${keys} key(s) no banco.`);
} catch (e) {
  console.error('Erro:', e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
