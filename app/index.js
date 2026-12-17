const { Pool } = require('pg');
const { createApp } = require('./app');

const pool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS notes (
      id SERIAL PRIMARY KEY,
      content TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
}

const port = process.env.PORT || 3000;
let server;

function shutdown(signal) {
  console.log(`${signal} ontvangen, netjes afsluiten...`);
  // noodrem: moet korter zijn dan terminationGracePeriodSeconds (30 s)
  setTimeout(() => {
    console.error('Afsluiten duurde te lang, geforceerd stoppen');
    process.exit(1);
  }, 20000).unref();

  if (!server) return process.exit(0);
  server.close(async () => {
    try { await pool.end(); } catch (e) { console.error(e); }
    process.exit(0);
  });
  if (server.closeIdleConnections) server.closeIdleConnections();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

initDb()
  .then(() => {
    server = createApp(pool).listen(port, () =>
      console.log(`Notes app listening on port ${port}`)
    );
    // Node sluit idle keep-alive verbindingen na 5 s. Traefik hergebruikt ze langer,
    // wat sporadische 502's geeft. Daarom hier hoger dan de idle-timeout van de proxy.
    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;   // altijd groter dan keepAliveTimeout
  })
  .catch((err) => {
    console.error('Failed to initialize DB:', err);
    process.exit(1);
  });
