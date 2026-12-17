# Stepper

> AI inference orchestration for TypeScript and Node.js applications.

[![CI Status](https://github.com/samuel-adedigba/ai-inference-stepper/actions/workflows/ci.yml/badge.svg)](https://github.com/samuel-adedigba/ai-inference-stepper/actions)
[![npm version](https://img.shields.io/npm/v/ai-inference-stepper.svg)](https://www.npmjs.com/package/ai-inference-stepper)
[![npm downloads](https://img.shields.io/npm/dm/ai-inference-stepper.svg)](https://www.npmjs.com/package/ai-inference-stepper)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![Built With](https://img.shields.io/badge/Built%20With-TypeScript%20%26%20Node.js-informational)](https://www.typescriptlang.org/)

**Stepper** is a TypeScript-first AI inference orchestrator that makes AI workflows reliable under production load.
It provides queue-backed execution, Redis caching, provider failover, circuit breakers, rate limiting, and callback/webhook delivery.

Stepper is a generic reliability layer. It is not limited to commit reports or CommitDiary. You can use it for
classification, extraction, summarization, moderation, enrichment, translation, indexing, and other workflows that
need an asynchronous inference job with a validated result.

## Links

### Documentation

- [Documentation home](./docs/README.md) — choose a path by integration goal
- [Developer implementation guide](./docs/DEVELOPER_IMPLEMENTATION_GUIDE.md) — complete setup and API procedure
- [Architecture reference](./ARCHITECTURE.md) — queues, workers, cache, and provider flow
- [Testing guide](./TESTING_GUIDE.md) — local verification and integration checks
- [API feedback and implementation status](./docs/STEPPER_API_FEEDBACK.md) — current improvements and help wanted

### Repository context

- Root README: [../../README.md](../../README.md)
- CommitDiary API: [../api/README.md](../api/README.md)
- Web Dashboard: [../web-dashboard/README.md](../web-dashboard/README.md)
- VS Code Extension: [../extension/README.md](../extension/README.md)
- Core Package: [../core/README.md](../core/README.md)

## Why Stepper

AI applications frequently face provider outages, throttling, inconsistent outputs, and long-running tasks that block product flows. Stepper acts as a reliability layer between your app and AI providers.

- Handles provider fallback automatically
- Queues long-running work with BullMQ
- Uses Redis caching with stale-while-revalidate
- Applies circuit breaking and rate limits per provider
- Delivers outcomes via callbacks or webhooks

## Installation

```bash
npm install ai-inference-stepper
```

Or with pnpm:

```bash
pnpm add ai-inference-stepper
```

## Quick Start

### 1. Initialize

```ts
import { initStepper, registerCallbacks, enqueueReport } from "ai-inference-stepper";

initStepper({
  config: {
    redis: { url: "redis://localhost:6379" },
  },
});
```

### 2. Register callbacks

```ts
registerCallbacks({
  onSuccess: (jobId, provider, data) => {
    console.log(`Job ${jobId} completed via ${provider}`);
    console.log(data);
  },
  onFailure: (jobId, errors) => {
    console.error(`Job ${jobId} failed`, errors);
  },
});
```

### 3. Enqueue a task

```ts
const result = await enqueueReport({
  commitSha: "abc123",
  message: "Refactor API service",
  files: ["src/api/report.service.ts"],
});

console.log(result);
```

## Run as a Service

```bash
npx ai-inference-stepper
```

For local development inside this repo:

```bash
cd packages/stepper
pnpm install
cp .env.example .env
docker run -d -p 6379:6379 redis:alpine
pnpm dev
```

## Architecture Overview

```mermaid
flowchart TD
    subgraph Client
        Req[Request]
    end

    subgraph "Stepper Core"
        CheckCache{Check Cache}
        Redis[(Redis Cache)]
        Queue[BullMQ Job Queue]
        Worker[Worker Process]

        Req --> CheckCache
        CheckCache -- Cache Hit --> ReturnCached[Return Cached Result]
        CheckCache -- Cache Miss --> Queue
        Queue --> Worker
        Redis --> CheckCache
    end

    subgraph "Inference Engine"
        Worker --> P1{Provider 1}
        P1 -- Success --> Success[Finalize Result]
        P1 -- Fail/Rate Limit --> P2{Provider 2}
        P2 -- Success --> Success
        P2 -- Fail --> P3{Provider 3}
        P3 -- Success --> Success
        P3 -- Fail --> DLQ[Dead Letter Queue]
    end

    subgraph "Completion"
        Success --> CacheUpdate[Update Cache]
        CacheUpdate --> Callback[Run Callback/Webhook]
    end

    ReturnCached -.-> Client
    Callback -.-> Client
```

## Usage Modes

For a complete implementation guide, see [Developer implementation guide](./docs/DEVELOPER_IMPLEMENTATION_GUIDE.md).

### Mode A: Library Integration

Use this for monorepos or tightly-coupled services.

```ts
import { initStepper, registerCallbacks, enqueueReport } from "ai-inference-stepper";

initStepper({
  config: {
    redis: { url: process.env.REDIS_URL ?? "redis://localhost:6379" },
  },
  providers: [
    {
      name: "gemini",
      enabled: true,
      apiKey: process.env.GEMINI_API_KEY,
      baseUrl: "https://generativelanguage.googleapis.com/v1",
      modelName: "gemini-pro",
      concurrency: 2,
      rateLimitRPM: 5,
    },
  ],
});

registerCallbacks({
  onSuccess: (jobId, provider) => console.log(`Success: ${jobId} via ${provider}`),
  onFailure: (jobId, errors) => console.error(`Failure: ${jobId}`, errors),
});

await enqueueReport({
  commitSha: "abc123",
  message: "Fix authentication bug",
  files: ["src/auth/session.ts"],
});
```

### Mode B: HTTP Service

Use this for distributed systems.

```bash
curl -X POST http://localhost:3001/v1/reports \
  -H "Content-Type: application/json" \
  -d '{
    "message": "Refactor API service",
    "files": ["src/app.ts"]
  }'
```

Example response:

```json
{
  "status": "queued",
  "jobId": "job_123",
  "statusUrl": "/v1/reports/job_123"
}
```

Generic requests use `/v1/generate`, not the legacy `/v1/reports` preset. See the implementation guide for the
complete request and response contract. For multiple independently identified requests, use `/v1/generate/batch` and
read the [batch generation section](./docs/DEVELOPER_IMPLEMENTATION_GUIDE.md#batch-generation).

## Environment

```env
REDIS_URL=redis://localhost:6379
QUEUE_NAME=stepper-single
BATCH_QUEUE_NAME=stepper-batch
BATCH_QUEUE_CONCURRENCY=2
BATCH_MAX_CONCURRENCY=5
BATCH_MAX_ITEMS=100
GEMINI_API_KEY=
COHERE_API_KEY=
HF_API_KEY=
STEPPER_PORT=3005
NODE_ENV=development
```

In production, callback delivery is limited to the origin in `API_URL` plus
origins explicitly listed in `CALLBACK_ALLOWED_ORIGINS` (comma-separated).

## CommitDiary Integration

Stepper powers CommitDiary report generation:

1. Extension/API submits report jobs.
2. Stepper validates input and fits high-signal commit evidence to a bounded model context.
3. Stepper checks cache and queues when needed.
4. Worker processes through configured providers and validates structured output.
5. Result and generation provenance return via callback/webhook.
6. API stores the full report and triggers downstream notifications.

```mermaid
flowchart LR
  A[CommitDiary API] --> B[Stepper enqueueReport]
  B --> C[Queue and Provider Orchestration]
  C --> D[Callback to API]
  D --> E[Report Saved]
  E --> F[Webhooks and Notifications]
```

### Deployment and update flow

CommitDiary production and staging use Stepper over HTTP. The API reads
`STEPPER_URL` and authenticates with `STEPPER_API_KEY`; it does not download or
update Stepper at runtime.

The standalone [`ai-inference-stepper`](https://github.com/samuel-adedigba/ai-inference-stepper)
repository is the deployment source for the Render Stepper service. A Stepper
change reaches CommitDiary only after this sequence:

1. Implement and verify the change in the standalone Stepper repository.
2. Keep `packages/stepper` synchronized with that release so this monorepo's
   integration tests and documentation match the deployed service.
3. Push the Stepper deployment branch and wait for Render's health check to pass.
4. Deploy CommitDiary only when the HTTP contract or required environment
   variables changed. Compatible internal Stepper fixes need no API redeploy.
5. Verify enqueue, job status, and callback delivery in staging before promoting
   the same Stepper revision to production.

The API dependency on the npm package is retained for local package mode, but
deployed `NODE_ENV=production` instances always use the HTTP service. Updating
that npm dependency alone therefore does not update the deployed Stepper.

For the free Render staging service, the standalone Stepper workflow
`.github/workflows/keep-alive.yml` calls `/health` every 13 minutes. Configure
the `STAGING_STEPPER_URL` secret in that repository's GitHub `staging`
environment. Production services on Coolify do not use this workflow.

The workflow can be paused while staging is idle (it was on 2026-12-17). Pushing
code does not restart it:

```bash
gh workflow enable keep-alive.yml -R samuel-adedigba/ai-inference-stepper
gh workflow disable keep-alive.yml -R samuel-adedigba/ai-inference-stepper
```

## Component Docs

- Cache: [./src/cache/README.md](./src/cache/README.md)
- Providers: [./src/providers/README.md](./src/providers/README.md)
- Queue: [./src/queue/README.md](./src/queue/README.md)
- Metrics: [./src/metrics/README.md](./src/metrics/README.md)
- Alerts: [./src/alerts/README.md](./src/alerts/README.md)
- Validation: [./src/validation/README.md](./src/validation/README.md)

## Contributing

- Issues: [https://github.com/samuel-adedigba/ai-inference-stepper/issues](https://github.com/samuel-adedigba/ai-inference-stepper/issues)
- Pull Requests: [https://github.com/samuel-adedigba/ai-inference-stepper/pulls](https://github.com/samuel-adedigba/ai-inference-stepper/pulls)

## License

MIT. See [LICENSE](./LICENSE).
