# OmniRoute

**OmniRoute for OpenChamber — your self-hosted gateway as an OpenCode provider with a usage monitor.**

An OpenChamber extension that connects to an [OmniRoute](https://github.com/cheaper-inference/OmniRoute)
gateway and registers it as the OpenCode provider `omniroute`. It ships a GUI
panel, a local host service, and an OpenCode v2 plugin half: enter your gateway
URL and API key, verify the connection, browse and hide models from the live
`/v1/models` catalog, run a 64-token test call, and show usage in OpenChamber's
Usage list.

## Features

- **Connection setup**: enter your OmniRoute base URL (default
  `http://localhost:20128/v1`) and API key in the panel. The key is verified
  against `GET /v1/models` before saving and written only to
  `~/.config/opencode/omniroute-key` (mode `600`). The panel shows a mask, never
  the key.
- **Provider registration**: adds provider `omniroute` on OpenCode's
  OpenAI-compatible runtime at your gateway URL; model metadata (context
  window, output limit, tools, vision, reasoning effort tiers) is refreshed
  from `GET /v1/models`.
- **Live model catalog**: reads the gateway's `/v1/models` (chat models only;
  image/audio/embedding/rerank entries are skipped), caches it in
  `~/.cache/omniroute/catalog.json`, and falls back to the stale cache when the
  gateway is offline.
- **Model hiding**: hide noisy models from the OpenCode picker without editing
  config; hidden ids persist in `~/.config/opencode/omniroute.json`.
- **Thinking levels (reasoning effort)**: when OmniRoute publishes
  `capabilities.effort_tiers` for a model, each tier becomes an OpenCode model
  variant (`{ id: tier, settings: { reasoningEffort: tier } }`) and appears as
  the composer's **Thinking** menu. When a reasoning-capable model has no
  declared tiers (manual custom models, some synced rows), the extension falls
  back to the same conservative family map the RouterPlus extension uses
  (`deepseek/*`, `claude-*`, `gpt-*`, Gemini, GLM, Kimi, MiniMax, Grok, Qwen,
  …); models explicitly marked non-reasoning or from unknown families get no
  Thinking menu.
- **Stable session ids for sticky routing**: every OmniRoute request carries
  one consistent `x-session-id` per OpenCode session (OmniRoute accepts
  `X-Session-Id` as its sticky session key).
- **One-shot test call**: sends a 64-token chat completion through the gateway
  and reports the reply, token counts, route headers, request id, and latency.
  Failures show OmniRoute's error type and HTTP status instead of a generic
  error.
- **Usage monitor**: answers OpenChamber's quota-provider protocol from
  `GET /api/usage/om-usage?format=json` using the same API key:
  - **Personal quota** (when the key has usage limits enabled): `Daily`,
    `Weekly`, and `5-hour` spend windows with spent/limit USD and reset times.
  - **Provider quota** (when OmniRoute has cached provider quota snapshots):
    one window per connection quota, e.g. `Claude session (5h)`,
    `Claude weekly (7d)`, `Codex weekly`, with used percent, raw used/total,
    and reset time.
  - When the key does not have `allowUsageCommand` enabled, OmniRoute answers
    `403`; the panel and the Usage card say usage is disabled for this key
    instead of showing zeros.
- **Rail icon**: `logos/omniroute.svg` is a transparent `currentColor` glyph
  over `viewBox="0 0 24 24"`, so the host can paint it as a theme mask in the
  sidebar rail and provider picker.
- **No build step on install**: `panel/main.js` is committed as a classic IIFE.

## Requirements

- OpenChamber `>= 2.7.0` (verified on OpenChamber 2.10.x with OpenCode v2)
- A running OmniRoute gateway reachable from this machine and an OmniRoute API
  key. For the usage monitor, enable **`allowUsageCommand`** on that key in
  OmniRoute's API-key manager (it is off by default).
- Bun only if you rebuild the panel during development.

## Install

### From a local folder

1. Open **Settings → Extensions** in OpenChamber.
2. Add an extension from a folder and select this repository (or run
   `bun node_modules/@openchamber/sdk/scripts/check-guest.ts .` first).
3. Approve the requested capabilities:
   - `service` — the local host service that verifies the connection, refreshes
     the catalog, runs the test call, and answers quota reads
   - `filesystem` — `~/.config/opencode/omniroute.json`,
     `~/.config/opencode/omniroute-key`, and `~/.cache/omniroute/**`
   - `opencodePlugin` — registers the `omniroute` provider with OpenCode
4. Open the **OmniRoute** panel, enter your gateway URL and API key, and save.

The service runs as a host process with your user access. The declared
filesystem/service permissions are intent and API boundaries, not an OS
sandbox.

### From GitHub

Install the repository from its Git URL in OpenChamber's extension dialog once
it is pushed.

## Configuration

| Path | Contents | Mode |
|---|---|---|
| `~/.config/opencode/omniroute-key` | API key, one line | `600` |
| `~/.config/opencode/omniroute.json` | `{ "version": 1, "baseURL": "http://localhost:20128/v1", "hiddenModels": ["…"] }` | `600` |
| `~/.cache/omniroute/catalog.json` | Last successful `/v1/models` catalog | `600` |

The base URL is normalised: a bare origin such as `http://localhost:20128`
becomes `http://localhost:20128/v1`; credentials, query strings, and fragments
are rejected. The plugin also falls back to the `OMNIROUTE_API_KEY` environment
variable when no key file exists. The service only considers the key file, so
the panel reflects what it can verify.

### What the plugin registers

For provider `omniroute`, on every provider rebuild the plugin:

- sets `package` = `@opencode/ai/providers/openai-compatible`
- sets `settings.baseURL` = the configured gateway base URL
- sets `settings.apiKey` = the key value read at transform time (never a
  `{file:…}` placeholder, which OpenCode does not resolve for providers added
  through `ctx.provider.transform`)
- registers every non-hidden chat model from the catalog with:
  - `variants` = one entry per `capabilities.effort_tiers` value:
    `{ id: tier, settings: { reasoningEffort: tier } }`; if the model is
    reasoning-capable but declares no tiers, the family heuristic in
    `reasoningLevelsFor()` supplies them
  - `limit.context` = `context_length` (fallback `128000`)
  - `limit.output` = `max_output_tokens` (fallback `32768`)
  - `capabilities.tools` = `capabilities.tool_calling !== false`,
    `capabilities.input` = `["text"]` or `["text", "image"]` (from
    `input_modalities` / `capabilities.vision`), `capabilities.output` =
    `["text"]`
  - `time.released` from `release_date` when present
  - no cost block (OmniRoute's `/v1/models` does not publish pricing)

Changes to the key file, settings, or catalog cache trigger a debounced
provider reload without restarting OpenChamber.

## Usage monitor

OpenChamber's quota provider wire is
`POST /quota` with `{ v: 1, requestId, method: "usage.read", provider, input }`.
The service calls:

```http
GET <gateway-origin>/api/usage/om-usage?format=json
Authorization: Bearer <your-api-key>
```

OmniRoute's self-service endpoint returns a discriminated shape:

- `{ "allowed": false, "error": { "message": "…" } }` with HTTP `403` when the
  key does not have `allowUsageCommand` enabled. The panel shows **Usage
  disabled** with the gateway's message and where to enable it; the Usage card
  shows the same error instead of zeros.
- `{ "allowed": true, "personal": {…} | null, "provider": {…} | null,
  "providers": [ … ] }` on success:
  - `personal` carries `dailySpentUsd` / `dailyLimitUsd` / `dailyResetAtIso`,
    `weeklySpentUsd` / `weeklyLimitUsd` / `weeklyResetAtIso`, and optional
    `fiveHourSpentUsd` / `fiveHourLimitUsd` / `fiveHourResetAtIso`.
  - each provider snapshot carries `connectionId`, `provider`, `plan`, and
    `quotas` keyed by window name (e.g. `session (5h)`, `weekly (7d)`) with
    `used`, `total`, `remaining`, `remainingPercentage`, `usedPercentage`, and
    `resetAt`.

Mapping to OpenChamber windows:

| Window | Source | Value |
|---|---|---|
| `Daily` | `personal.daily*` when `personal.enabled` | spend window, resetAt from ISO |
| `Weekly` | `personal.weekly*` when `personal.enabled` | spend window, resetAt from ISO |
| `5-hour` | `personal.fiveHour*` when present | spend window, resetAt from ISO |
| `<Provider> <window>` | each `providers[].quotas[]` entry | usedPercent from `usedPercentage` / `used÷total` / `100−remainingPercentage`, valueLabel `used / total` or `remaining% left`, resetAt |

OpenChamber caps a provider at 32 windows; the service stops adding provider
windows at that limit and disambiguates duplicate labels with a short
connection id suffix. Results are memoized for 10 seconds in the service;
`/verify` and `/quota` force a fresh read.

A key with no personal limits and no cached provider quotas returns
`usage: null` with an explanatory error ("No usage data available yet…")
rather than invented numbers.

## Test call

The panel's **Run test call** sends one non-streamed
`POST /v1/chat/completions` with `max_tokens: 64` to the selected model
(default: the first non-hidden model in the catalog) and reports:

- reply text
- prompt / completion / total tokens
- `x-omniroute-provider` and `x-omniroute-model` when returned
- `x-request-id` and latency

Failures return OmniRoute's error message, type, HTTP status, and request id.
Test calls are never automatic.

## Security

- The key is verified before being written, stored only in the mode-`600` key
  file, never returned by the service (only a mask such as
  `sk-omn…cdef (45 chars)`), and never written to settings or logs.
- Writes are atomic (temp file + rename) and forced to mode `600`.
- The service listens only on `127.0.0.1:${OPENCHAMBER_SERVICE_PORT}` and
  requires `Authorization: Bearer ${OPENCHAMBER_SERVICE_TOKEN}` on every
  request, including `/health`.
- File mode `600` protects the key from other OS users, not from processes
  running as your user. The extension must read the key to send it to
  OmniRoute.

## Development

```bash
npm install
npm run build        # bun scripts/build-panel.mjs → panel/main.js (committed)
npm test             # core + service + plugin + panel tests
bun node_modules/@openchamber/sdk/scripts/check-guest.ts .
```

Layout:

```text
package.json            OpenChamber manifest + scripts
logos/omniroute.svg     provider/extension logo (currentColor mask)
plugin/
  core.js               settings, base URL, key, catalog, API, cache logic
  quota.js              pure usage-window helpers (browser-safe)
  index.js              OpenCode v2 plugin (provider.transform + session hook)
service/main.js         Host service HTTP API, verification, test call, quota
panel/
  index.html            Panel iframe shell
  src/controller.js     Panel controller (tested without a browser)
  src/main.js           Panel UI
  main.js               Built IIFE asset (committed)
scripts/                Build and hermetic tests
```

### Service API (loopback only)

All endpoints require `Authorization: Bearer <OPENCHAMBER_SERVICE_TOKEN>`.

- `GET /health`
- `GET /state` — base URL, key state/mask, usage status (`ok` / `disabled` /
  `error` / `none`), catalog models (with `vision`, `hidden`, `registered`,
  `reasoning` tiers), catalog status, paths
- `POST /key` — `{ key, baseURL? }`: verify via `GET /v1/models`, save base URL
  and key, cache the catalog, best-effort usage read
- `PUT /config` — `{ baseURL }`: update the gateway URL (clears the old catalog
  cache) and refresh the catalog with the saved key
- `DELETE /key` — remove the key and catalog cache
- `POST /verify` — re-check the saved key (`{ ok, state }` or
  `{ ok: false, error, status, errorType, requestId, state }`)
- `POST /catalog/refresh` — refetch `/v1/models`
- `PUT /models/hidden` — `{ modelId, hidden }`
- `POST /test` — `{ model? }` one 64-token chat completion
- `POST /quota` — OpenChamber quota-provider wire

Environment overrides (used by tests, optional otherwise):
`OMNIROUTE_TIMEOUT_MS`, `OMNIROUTE_TEST_TIMEOUT_MS`.

## Limitations

- Registers chat models only. OmniRoute entries with `type` other than `chat`
  (image, audio, embedding, moderation, music, rerank, video) are skipped.
- Usage requires the API key to have `allowUsageCommand` enabled; without it
  OmniRoute answers `403` and the extension reports usage as disabled.
- Provider quota snapshots only appear once OmniRoute has cached quota data
  for a connection; a fresh connection may show no provider windows yet.
- Personal quota windows only appear when the key has usage limits enabled
  (`usageLimitEnabled` with daily/weekly/5-hour USD limits).
- OmniRoute's `/v1/models` does not publish pricing, so registered models carry
  no cost block.
- Thinking levels come from `capabilities.effort_tiers`; when a
  reasoning-capable model declares none, the family heuristic in
  `reasoningLevelsFor()` applies. A new reasoning family that is not in that
  map gets no Thinking menu until a rule is added (or an OmniRoute
  `reasoning_efforts` model-capability override is set).
- Targets OpenChamber 2.10+ with OpenCode v2; legacy v1 config hooks are not
  included.

## License

MIT
