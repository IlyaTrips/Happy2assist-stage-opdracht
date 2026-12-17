const express = require('express');

function createApp(pool) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  app.get('/health', async (req, res) => {
    try {
      await pool.query('SELECT 1');
      res.status(200).json({ status: 'ok', db: 'connected' });
    } catch (err) {
      res.status(503).json({ status: 'error', db: 'disconnected' });
    }
  });

  app.get('/notes', async (req, res) => {
    try {
      const { rows } = await pool.query('SELECT * FROM notes ORDER BY created_at DESC');
      res.json(rows);
    } catch (err) {
      res.status(500).json({ error: 'Database error' });
    }
  });

  app.post('/notes', async (req, res) => {
    const { content } = req.body;
    if (!content || typeof content !== 'string') {
      return res.status(400).json({ error: 'Field "content" is required' });
    }
    try {
      const { rows } = await pool.query(
        'INSERT INTO notes (content) VALUES ($1) RETURNING *',
        [content]
      );
      res.status(201).json(rows[0]);
    } catch (err) {
      res.status(500).json({ error: 'Database error' });
    }
  });

  return app;
}

module.exports = { createApp };
