// Ponto de entrada usado pelo Render (Start Command: node src/index.js).
// Sobe a API e, se RUN_BOT=1, o bot do Discord no mesmo processo.
await import('./server.js');

if (process.env.RUN_BOT === '1') {
  if (!process.env.DISCORD_TOKEN) {
    console.error('RUN_BOT=1, mas DISCORD_TOKEN não foi definido: o bot não vai ligar (a API continua).');
  } else {
    await import('./bot.js');
  }
}
