// Ponto de entrada usado pelo Render (Start Command: node src/index.js).
// Sobe a API. O bot roda no seu PC; para rodar o bot aqui também, defina RUN_BOT=1.
await import('./server.js');
if (process.env.RUN_BOT === '1') await import('./bot.js');
