import { google } from 'googleapis';

const spreadsheetId = process.env.GOOGLE_SPREADSHEET_ID;
const sheetName = process.env.GOOGLE_SHEET_NAME || 'Hoja1';

async function resolveSheetTitle(sheets) {
  const metadata = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: 'sheets.properties.title',
  });
  const titles = (metadata.data.sheets || []).map((sheet) => sheet.properties.title);
  return titles.includes(sheetName) ? sheetName : titles[0];
}

function quoteSheet(title) {
  return `'${String(title).replaceAll("'", "''")}'`;
}

function getSheetsClient() {
  if (!spreadsheetId || !process.env.GOOGLE_CLIENT_EMAIL || !process.env.GOOGLE_PRIVATE_KEY) {
    console.warn('Google Sheets sync skipped: add GOOGLE_SPREADSHEET_ID, GOOGLE_CLIENT_EMAIL and GOOGLE_PRIVATE_KEY to .env');
    return null;
  }
  const auth = new google.auth.JWT({
    email: process.env.GOOGLE_CLIENT_EMAIL,
    key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n'),
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  return google.sheets({ version: 'v4', auth });
}

export async function syncEventToGoogleSheet(pool, eventId) {
  const sheets = getSheetsClient();
  if (!sheets) return;
  const activeSheetName = await resolveSheetTitle(sheets);
  if (!activeSheetName) throw new Error('El Google Sheet no tiene pestañas disponibles.');
  const result = await pool.query(
    `SELECT q.id, q.canonical_question, q.people_count, q.status,
            q.created_at, q.answered_at,
            COALESCE(string_agg(v.raw_question, ' | ' ORDER BY v.created_at), '') AS variants
     FROM question_groups q LEFT JOIN question_variants v ON v.group_id = q.id
     WHERE q.event_id = $1 GROUP BY q.id
     ORDER BY q.people_count DESC, q.created_at DESC`, [eventId]);
  const values = [
    ['ID', 'Pregunta principal', 'Personas', 'Estado', 'Creada', 'Respondida', 'Variantes'],
    ...result.rows.map((row) => [row.id, row.canonical_question, row.people_count, row.status,
      row.created_at?.toISOString() || '', row.answered_at?.toISOString() || '', row.variants]),
  ];
  const sheetRange = quoteSheet(activeSheetName);
  await sheets.spreadsheets.values.clear({ spreadsheetId, range: `${sheetRange}!A:G` });
  await sheets.spreadsheets.values.update({ spreadsheetId, range: `${sheetRange}!A1`,
    valueInputOption: 'USER_ENTERED', requestBody: { values } });
}
