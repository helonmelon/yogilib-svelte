# AI reading aids

Yogilib can help readers understand archive material without changing it.

| Feature         | Where                                | Who                |
| --------------- | ------------------------------------ | ------------------ |
| Summarise       | Reading companion on `/document/:id` | Signed-in accounts |
| Explain context | Reading companion on `/document/:id` | Signed-in accounts |
| Ask the archive | `/ask`                               | Signed-in accounts |

## How it works

- `src/lib/server/ai.ts` calls the Claude API (`claude-opus-5-5`, effort `medium`) through the official `@anthropic-ai/sdk`. Server-side fallback (`fallbacks: "default"`) re-runs a declined request on a suitable model; a final refusal is reported to the reader.
- Documents are sent whole as citation-enabled document blocks, so every answer comes back with the exact passages it relied on. The UI shows them under **Sources** with links to the documents.
- "Ask the archive" retrieves up to six candidate documents with the archive's own text search (whole question, then its longest words) and answers only from those. Vector or semantic retrieval can replace this step later without changing the API.
- Answers are labelled as machine-generated, shown beside the text and **never written into documents or revisions**. Originals, Devanagari spelling and source calendars are preserved; the prompt forbids "correcting" archaic wording.
- Answers are cached in memory per document version, mode and interface language, so an edit invalidates them and repeat views cost nothing.

## Configuration and limits

- The feature is hidden until the server has `ANTHROPIC_API_KEY`. The key stays on the server; the mobile app reaches the feature only through the JSON API.
- Each account may make `YOGILIB_AI_HOURLY_LIMIT` (default 30) uncached AI requests per hour. Like the login limiter this is in-process; multiple server instances need a shared limiter.
- Archive text is sent to Anthropic for each uncached request. Review this against the archive's publication terms before enabling it in production.

## API

| Method | Path                    | Body                                                   |
| ------ | ----------------------- | ------------------------------------------------------ |
| GET    | `/api/ai`               | — returns `{ available }`                              |
| POST   | `/api/documents/:id/ai` | `{ mode: "summary" \| "explain", lang: "en" \| "ne" }` |
| POST   | `/api/ai/ask`           | `{ question, lang }`                                   |

Tests (`tests/ai.test.ts`) use a stand-in client; they never call the live API.
