import mysql from 'mysql2/promise';
import { readFileSync, existsSync } from 'node:fs';
import { config } from './config.js';

const { host, port, user, password, database, caCert } = config.db;
if (!host || !user || !password) {
  console.error(
    'Dados do banco ausentes: defina DB_HOST, DB_PORT, DB_USER, DB_PASSWORD e DB_NAME ' +
      '(no .env do PC, ou em Environment no Render).'
  );
  process.exit(1);
}

// A Aiven exige SSL. Com o ca.pem dela, o certificado do servidor é verificado.
let ssl;
if (existsSync(caCert)) {
  ssl = { ca: readFileSync(caCert, 'utf8'), rejectUnauthorized: true };
} else {
  console.warn(
    `[aviso] ${caCert} não encontrado: conectando com SSL sem verificar o certificado.\n` +
      '        Na Aiven, clique em "CA certificate > Show/Download" e salve como ca.pem na pasta do projeto.'
  );
  ssl = { rejectUnauthorized: false };
}

export const pool = mysql.createPool({
  host,
  port,
  user,
  password,
  database,
  ssl,
  connectionLimit: 10,
  waitForConnections: true,
  enableKeepAlive: true,
});

/** Retorna as linhas de um SELECT, ou o resultado (affectedRows, insertId) de INSERT/UPDATE/DELETE. */
export const query = async (sql, params = []) => (await pool.query(sql, params))[0];
export const one = async (sql, params = []) => (await query(sql, params))[0];

/** Executa várias queries numa transação (tudo ou nada). fn recebe (sql, params) => linhas/resultado. */
export async function tx(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(async (sql, params = []) => (await conn.query(sql, params))[0]);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

export async function initDb() {
  // utf8mb4_0900_ai_ci: comparação sem diferenciar maiúsculas/minúsculas (JOAO = joao)
  await query(`
    CREATE TABLE IF NOT EXISTS users (
      id            INT          NOT NULL AUTO_INCREMENT PRIMARY KEY,
      username      VARCHAR(32)  NOT NULL UNIQUE,
      password_hash VARCHAR(200) NOT NULL,
      hwid          VARCHAR(256) NULL,
      expires_at    BIGINT       NULL COMMENT 'NULL = vitalicio',
      banned        TINYINT(1)   NOT NULL DEFAULT 0,
      created_at    BIGINT       NOT NULL,
      created_by    VARCHAR(100) NULL,
      last_login    BIGINT       NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);

  await query(`
    CREATE TABLE IF NOT EXISTS license_keys (
      \`key\`     VARCHAR(64)  NOT NULL PRIMARY KEY,
      days       INT          NOT NULL COMMENT '0 = vitalicio',
      used_by    VARCHAR(32)  NULL,
      used_at    BIGINT       NULL,
      created_at BIGINT       NOT NULL,
      created_by VARCHAR(100) NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`);
}
