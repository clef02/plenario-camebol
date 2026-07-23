import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import Groq from 'groq-sdk';
import ws from 'ws';
import { Pool, neonConfig } from '@neondatabase/serverless';
import { writeEventCsv } from './export-csv.js';
import { syncEventToGoogleSheet } from './google-sheets.js';

neonConfig.webSocketConstructor = ws;

const required = ['DATABASE_URL', 'GROQ_API_KEY'];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')}`);

const app = express();
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

pool.on('error', (error) => {
  console.error('Neon se desconectó temporalmente:', error.message);
});
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
const pendingSyncs = new Set();
let syncTimer = null;
let workerBusy = false;

app.use(cors());
app.use(express.json({ limit: '20kb' }));

const groupingSchema = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['merge', 'create'] },
    questionId: { type: ['string', 'null'] },
    canonicalQuestion: { type: ['string', 'null'] },
  },
  required: ['action', 'questionId', 'canonicalQuestion'],
  additionalProperties: false,
};

async function decideGrouping(newQuestion, mainQuestions) {
  try {
    const response = await groq.chat.completions.create({
      model: 'openai/gpt-oss-20b',
      temperature: 0,
      messages: [
        { role: 'system', content: 'Clasifica preguntas de una conferencia. Usa merge solo si la nueva pregunta trata claramente del mismo tema que una pregunta existente. Si no hay una coincidencia clara, usa create. Nunca inventes IDs. Devuelve unicamente el objeto JSON solicitado.' },
        { role: 'user', content: JSON.stringify({ newQuestion, mainQuestions }) },
      ],
      response_format: { type: 'json_schema', json_schema: { name: 'grouping_decision', strict: true, schema: groupingSchema } },
    });
    const decision = JSON.parse(response.choices[0].message.content);
    if (decision.action === 'merge' && typeof decision.questionId === 'string') return decision;
    if (decision.action === 'create' && typeof decision.canonicalQuestion === 'string') return decision;
  } catch (error) {
    console.error('Groq grouping failed:', error.message);
  }
  return { action: 'create', questionId: null, canonicalQuestion: newQuestion };
}

function scheduleSync(eventId) {
  pendingSyncs.add(eventId);
  if (syncTimer) return;
  syncTimer = setTimeout(async () => {
    const eventIds = [...pendingSyncs];
    pendingSyncs.clear();
    syncTimer = null;
    for (const id of eventIds) {
      try {
        await writeEventCsv(pool, id);
        await syncEventToGoogleSheet(pool, id);
      } catch (error) {
        console.error(`Export sync failed for event ${id}:`, error.message);
      }
    }
  }, 2000);
}

async function processOneJob() {
  if (workerBusy) return;
  workerBusy = true;
  const claim = await pool.connect();
  try {
    await claim.query('BEGIN');
    const queued = await claim.query(
      `SELECT id, event_id, raw_question FROM question_jobs
       WHERE status = 'queued' ORDER BY created_at ASC
       FOR UPDATE SKIP LOCKED LIMIT 1`,
    );
    if (!queued.rowCount) {
      await claim.query('COMMIT');
      return;
    }
    const job = queued.rows[0];
    await claim.query(`UPDATE question_jobs SET status = 'processing', attempts = attempts + 1 WHERE id = $1`, [job.id]);
    await claim.query('COMMIT');

    const main = await pool.query(
      `SELECT id, canonical_question AS "canonicalQuestion"
       FROM question_groups WHERE event_id = $1 ORDER BY people_count DESC, created_at DESC`,
      [job.event_id],
    );
    const decision = await decideGrouping(job.raw_question, main.rows);
    const tx = await pool.connect();
    try {
      await tx.query('BEGIN');
      let groupId;
      if (decision.action === 'merge') {
        const group = await tx.query(
          `SELECT id FROM question_groups WHERE id = $1 AND event_id = $2 FOR UPDATE`,
          [decision.questionId, job.event_id],
        );
        if (group.rowCount) {
          groupId = group.rows[0].id;
          await tx.query(`INSERT INTO question_variants (group_id, raw_question) VALUES ($1, $2)`, [groupId, job.raw_question]);
          await tx.query(`UPDATE question_groups SET people_count = people_count + 1, updated_at = NOW() WHERE id = $1`, [groupId]);
        }
      }
      if (!groupId) {
        const created = await tx.query(
          `INSERT INTO question_groups (event_id, canonical_question) VALUES ($1, $2) RETURNING id`,
          [job.event_id, decision.canonicalQuestion || job.raw_question],
        );
        groupId = created.rows[0].id;
        await tx.query(`INSERT INTO question_variants (group_id, raw_question) VALUES ($1, $2)`, [groupId, job.raw_question]);
      }
      await tx.query(
        `UPDATE question_jobs SET status = 'completed', group_id = $1, processed_at = NOW() WHERE id = $2`,
        [groupId, job.id],
      );
      await tx.query('COMMIT');
      scheduleSync(job.event_id);
    } catch (error) {
      await tx.query('ROLLBACK').catch(() => {});
      await pool.query(`UPDATE question_jobs SET status = 'failed', error_message = $1 WHERE id = $2`, [error.message, job.id]);
      console.error('Question job failed:', error.message);
    } finally {
      tx.release();
    }
  } finally {
    claim.release();
    workerBusy = false;
  }
}

setInterval(() => processOneJob().catch((error) => console.error('Worker error:', error.message)), 250);

app.get('/health', (_req, res) => res.json({ ok: true }));

app.get('/api/events/slug/:slug', async (req, res) => {
  try {
    const result = await pool.query(`SELECT id, name, slug FROM events WHERE slug = $1 AND is_active = TRUE`, [req.params.slug]);
    if (!result.rowCount) return res.status(404).json({ error: 'Evento no encontrado.' });
    res.json({ event: result.rows[0] });
  } catch { res.status(500).json({ error: 'No se pudo cargar el evento.' }); }
});

app.get('/api/events/:eventId/questions', async (req, res) => {
  try {
    const search = String(req.query.search || '').trim();
    const status = req.query.status ? String(req.query.status) : null;
    const result = await pool.query(
      `SELECT q.id, q.canonical_question, q.people_count, q.status, q.created_at, q.answered_at,
              COALESCE(json_agg(json_build_object('id', v.id, 'text', v.raw_question, 'createdAt', v.created_at)
              ORDER BY v.created_at DESC) FILTER (WHERE v.id IS NOT NULL), '[]') AS variants
       FROM question_groups q LEFT JOIN question_variants v ON v.group_id = q.id
       WHERE q.event_id = $1
         AND ($2 = '' OR q.canonical_question ILIKE '%' || $2 || '%' OR EXISTS
           (SELECT 1 FROM question_variants sv WHERE sv.group_id = q.id AND sv.raw_question ILIKE '%' || $2 || '%'))
         AND ($3::text IS NULL OR q.status = $3)
       GROUP BY q.id ORDER BY q.people_count DESC, q.created_at DESC`,
      [req.params.eventId, search, status],
    );
    res.json({ questions: result.rows });
  } catch { res.status(500).json({ error: 'No se pudieron cargar las preguntas.' }); }
});

app.post('/api/events/:eventId/questions', async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > 500) return res.status(400).json({ error: 'La pregunta debe tener entre 1 y 500 caracteres.' });
  const key = req.get('Idempotency-Key') || crypto.randomUUID();
  try {
    const result = await pool.query(
      `INSERT INTO question_jobs (event_id, raw_question, idempotency_key)
       VALUES ($1, $2, $3) ON CONFLICT (event_id, idempotency_key) DO NOTHING
       RETURNING id`, [req.params.eventId, text, key],
    );
    const job = result.rowCount ? result.rows[0] : (await pool.query(
      `SELECT id FROM question_jobs WHERE event_id = $1 AND idempotency_key = $2`, [req.params.eventId, key])).rows[0];
    res.status(202).json({ submissionId: job.id, status: 'queued', message: 'Tu pregunta fue recibida y será procesada.' });
  } catch (error) {
    console.error('Queue insert failed:', error.message);
    res.status(500).json({ error: 'No se pudo recibir la pregunta.' });
  }
});

app.get('/api/questions/jobs/:jobId', async (req, res) => {
  const result = await pool.query(`SELECT id, status, group_id, error_message, processed_at FROM question_jobs WHERE id = $1`, [req.params.jobId]);
  if (!result.rowCount) return res.status(404).json({ error: 'Envío no encontrado.' });
  res.json({ job: result.rows[0] });
});

app.patch('/api/events/:eventId/questions/:questionId/status', async (req, res) => {
  const status = req.body?.status;
  if (!['pending', 'answered'].includes(status)) return res.status(400).json({ error: 'Estado invalido.' });
  try {
    const result = await pool.query(
      `UPDATE question_groups SET status = $1, answered_at = CASE WHEN $1 = 'answered' THEN NOW() ELSE NULL END, updated_at = NOW()
       WHERE id = $2 AND event_id = $3 RETURNING id, status, answered_at`, [status, req.params.questionId, req.params.eventId],
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Pregunta no encontrada.' });
    scheduleSync(req.params.eventId);
    res.json({ question: result.rows[0] });
  } catch { res.status(500).json({ error: 'No se pudo actualizar el estado.' }); }
});

app.get('/api/events/:eventId/export.csv', async (req, res) => {
  try {
    const filePath = await writeEventCsv(pool, req.params.eventId);
    res.download(filePath, `preguntas-${req.params.eventId}.csv`);
  } catch { res.status(500).json({ error: 'No se pudo generar el archivo para Excel.' }); }
});

const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`Plenario API running on http://localhost:${port}`));
