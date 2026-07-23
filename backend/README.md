# Backend

1. Duplica `.env.example` y renómbralo a `.env`.
2. Pega en `DATABASE_URL` la connection string de Neon.
3. Pega en `GROQ_API_KEY` una clave nueva de Groq.
4. No pongas ninguna de estas claves en `index.html` ni `app.js`.

## Excel actualizado

Después de cada pregunta procesada se actualiza un archivo compatible con Excel en:

`backend/exports/<eventId>.csv`

También puedes descargarlo desde:

`GET /api/events/<eventId>/export.csv`

Excel abre el CSV directamente. El archivo contiene la pregunta principal, contador, estado, fechas y variantes.
