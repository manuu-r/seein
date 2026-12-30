# Local setup

## Required environment

```env
AI_PROVIDER=openai
OPENAI_MODEL=gpt-5.6-terra
OPENAI_API_KEY=...
CONTEXT_DRIVER=clickhouse
REFERENCE_SEARCH_DRIVER=firecrawl
FIRECRAWL_API_KEY=...
PLAYWRIGHT_HEADLESS=true
```

The example selects the OpenAI Responses API. The existing
`WORKFLOW_MAX_GEMINI_TOKENS_PER_PROJECT` setting limits metered tokens for
either provider. Web search and Firecrawl charges are separate.
To use Gemini, set `AI_PROVIDER=gemini` and provide `GEMINI_API_KEY` instead.
For text-only testing with OpenAI, set `REFERENCE_SEARCH_DRIVER=none`.
New dossiers then lack the images needed to unlock generation.

## Docker

```bash
cp .env.example .env
docker compose up --build
```

## Native development

Use Node 22 or newer.

```bash
npm ci
npx playwright install chromium
docker compose up clickhouse -d
npm run migrate
npm run dev
```

The API and UI are available at http://localhost:8787.

## Failure behavior

A missing key for the selected provider prevents startup. A malformed model response, invalid anatomical placement, source sandbox violation, TypeScript error, browser error, or failed quality gate is persisted and shown to the user. There is no deterministic scene or placeholder-render mode.
