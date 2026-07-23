# Arquitectura backend — Plenario

## Decisión

Monolito modular inicial con límites para separar servicios cuando crezca el volumen:

```text
Cliente QR / Panel moderador -> REST API -> Casos de uso -> Repositories -> PostgreSQL
                                            |-> QuestionGroupingService -> GPT
                                            |-> ExportService -> XLSX
```

El agrupamiento vive detrás de una interfaz. El MVP puede usar GPT y más adelante incorporar embeddings, búsqueda vectorial y re-ranking sin cambiar la API ni el modelo de dominio.

## Modelo de datos

```sql
CREATE TYPE question_status AS ENUM ('pending', 'answered');

CREATE TABLE question_groups (
  id UUID PRIMARY KEY,
  event_id UUID NOT NULL,
  canonical_question TEXT NOT NULL,
  people_count INTEGER NOT NULL DEFAULT 1 CHECK (people_count > 0),
  status question_status NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  answered_at TIMESTAMPTZ NULL
);

CREATE TABLE question_variants (
  id UUID PRIMARY KEY,
  group_id UUID NOT NULL REFERENCES question_groups(id) ON DELETE CASCADE,
  raw_question TEXT NOT NULL,
  attendee_key TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX question_groups_relevance_idx
  ON question_groups (event_id, people_count DESC, created_at DESC);
CREATE INDEX question_variants_group_idx
  ON question_variants (group_id, created_at DESC);
```

`attendee_key` es opcional y permite evitar contar dos veces al mismo asistente. Si el evento es completamente anónimo, puede quedar en `NULL`.

## Flujo de envío

1. `POST /events/:eventId/questions` valida longitud, evento activo, idempotency key y rate limit.
2. Obtiene un snapshot de las preguntas principales activas.
3. `QuestionGroupingService` recibe la pregunta nueva y ese snapshot.
4. El proveedor devuelve solo JSON validado: `merge` con `questionId` o `create` con `canonicalQuestion`.
5. Se valida que el `questionId` pertenezca al evento; nunca se confía directamente en un id devuelto por el modelo.
6. En una única transacción: `merge` inserta variante e incrementa `people_count`; `create` crea grupo con contador 1 e inserta primera variante.
7. Se responde al cliente si fue creada o agrupada.

Usar `SELECT ... FOR UPDATE` en `merge`. Para dos envíos simultáneos que creen el mismo tema, un job de consolidación posterior puede detectar duplicados; en fase 2 se puede usar similitud vectorial.

## API

```text
POST   /events/:eventId/questions
GET    /events/:eventId/questions?search=&status=&page=&limit=
PATCH  /events/:eventId/questions/:questionId/status
GET    /events/:eventId/questions/export.xlsx
GET    /events/:eventId/questions/:questionId/variants
```

Respuesta de creación:

```json
{
  "result": "merged",
  "questionId": "group-uuid",
  "peopleCount": 29,
  "message": "Tu pregunta coincide con una ya existente y ayudará a aumentar su relevancia."
}
```

El listado del moderador ordena por `people_count DESC, created_at DESC`, con búsqueda en pregunta canónica, variantes y estado.

## Contrato del servicio de IA

```ts
type GroupingDecision =
  | { action: 'merge'; questionId: string }
  | { action: 'create'; canonicalQuestion: string };

interface QuestionGroupingProvider {
  decide(input: {
    newQuestion: string;
    mainQuestions: Array<{ id: string; canonicalQuestion: string }>;
  }): Promise<GroupingDecision>;
}
```

El prompt debe indicar que solo puede elegir entre las preguntas recibidas, que no invente ids y que cree una nueva si la coincidencia no es clara. Validar con JSON Schema/Zod, aplicar timeout y reintentos limitados; el fallback seguro es `create`.

## Panel moderador y exportación

- Ver preguntas principales y contador.
- Expandir variantes.
- Buscar por texto y filtrar por estado.
- Marcar `pending` como `answered` y guardar `answered_at`.
- Exportar `ID | Pregunta principal | Personas | Estado | Creada | Respondida | Variantes`.

La exportación puede generarse con una librería XLSX en el MVP y pasar a un job descargable para eventos grandes.

## Seguridad y escalabilidad

- Rate limit por `eventId` + IP/token anónimo.
- Máximo de 500 caracteres y sanitización antes de renderizar/exportar.
- Moderación opcional antes de enviar al modelo.
- Cola asíncrona para eventos grandes (`processing` + worker).
- Cache breve de preguntas principales por evento.
- Idempotency key para evitar duplicados por doble click.
- Auditoría de proveedor, latencia, versión del prompt y respuesta del modelo.
- Permisos separados entre asistente y moderador.

## Evolución a embeddings

Generar embedding de cada pregunta nueva, buscar `top-k` grupos en `pgvector`, enviar a GPT solo la nueva pregunta y esos candidatos, y agrupar solo tras confirmar la decisión. La similitud vectorial filtra candidatos; GPT o un clasificador validado conserva la decisión de negocio.
