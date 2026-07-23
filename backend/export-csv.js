import fs from 'node:fs/promises';
import path from 'node:path';

const exportDirectory = path.join(process.cwd(), 'exports');

function csvCell(value) {
  const text = value == null ? '' : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export async function writeEventCsv(pool, eventId) {
  const result = await pool.query(
    `SELECT q.id, q.canonical_question, q.people_count, q.status,
            q.created_at, q.answered_at,
            COALESCE(string_agg(v.raw_question, ' | ' ORDER BY v.created_at), '') AS variants
     FROM question_groups q
     LEFT JOIN question_variants v ON v.group_id = q.id
     WHERE q.event_id = $1
     GROUP BY q.id
     ORDER BY q.people_count DESC, q.created_at DESC`,
    [eventId],
  );

  const header = ['ID', 'Pregunta principal', 'Personas', 'Estado', 'Creada', 'Respondida', 'Variantes'];
  const rows = result.rows.map((row) => [
    row.id, row.canonical_question, row.people_count, row.status,
    row.created_at?.toISOString(), row.answered_at?.toISOString() || '', row.variants,
  ]);
  const csv = [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
  await fs.mkdir(exportDirectory, { recursive: true });
  const filePath = path.join(exportDirectory, `${eventId}.csv`);
  await fs.writeFile(filePath, `\uFEFF${csv}\r\n`, 'utf8');
  return filePath;
}
