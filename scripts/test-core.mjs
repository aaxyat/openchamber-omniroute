// Hermetic tests for shared settings, base URL, key storage, model
// normalization, cache fallback, usage normalization, and quota windows.
// Run: node scripts/test-core.mjs

import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const home = mkdtempSync(join(tmpdir(), "omniroute-core-test-"))
process.env.HOME = home

const core = await import("../plugin/core.js")
const paths = core.pathsForHome(home)

const results = []
const check = async (name, fn) => {
  await fn()
  results.push(`  ok    ${name}`)
}

const modelsPayload = {
  object: "list",
  data: [
    {
      id: "cc/claude-opus-4-6",
      object: "model",
      owned_by: "claude",
      display_name: "Claude Opus 4.6",
      context_length: 200000,
      max_input_tokens: 180000,
      max_output_tokens: 64000,
      input_modalities: ["text", "image"],
      output_modalities: ["text"],
      capabilities: {
        tool_calling: true,
        reasoning: true,
        vision: true,
        effort_tiers: ["low", "medium", "high", "max"],
      },
      release_date: "2026-02-05",
    },
    {
      id: "codex/gpt-5.5",
      object: "model",
      owned_by: "codex",
      context_length: 400000,
      max_output_tokens: null,
      input_modalities: ["text"],
      output_modalities: ["text"],
      capabilities: { tool_calling: true, reasoning: true },
    },
    {
      id: "krea/krea-3",
      object: "model",
      type: "image",
      context_length: 1000,
      max_output_tokens: 1000,
      input_modalities: ["text", "image"],
      output_modalities: ["image"],
    },
    {
      id: "cc/claude-opus-4-6",
      display_name: "Duplicate should be ignored",
      context_length: 1,
    },
    {
      id: "gpt-4o-mini",
      display_name: "GPT-4o mini",
      input_modalities: ["text"],
      capabilities: { tool_calling: false },
    },
  ],
}

function jsonResponse(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json", ...headers },
  })
}

await check("pathsForHome places settings, key, and cache under the home directory", () => {
  assert.equal(paths.settingsPath, join(home, ".config", "opencode", "omniroute.json"))
  assert.equal(paths.keyPath, join(home, ".config", "opencode", "omniroute-key"))
  assert.equal(paths.cachePath, join(home, ".cache", "omniroute", "catalog.json"))
})

await check("normalizeBaseURL accepts origins and /v1 bases and rejects unsafe URLs", () => {
  assert.equal(core.normalizeBaseURL("http://localhost:20128"), "http://localhost:20128/v1")
  assert.equal(core.normalizeBaseURL("http://localhost:20128/"), "http://localhost:20128/v1")
  assert.equal(core.normalizeBaseURL("http://localhost:20128/v1"), "http://localhost:20128/v1")
  assert.equal(core.normalizeBaseURL("http://localhost:20128/v1/"), "http://localhost:20128/v1")
  assert.equal(core.normalizeBaseURL("https://gw.example.com/prefix"), "https://gw.example.com/prefix/v1")
  assert.equal(core.normalizeBaseURL(" https://gw.example.com/v1 "), "https://gw.example.com/v1")
  assert.throws(() => core.normalizeBaseURL(""), /must not be empty/)
  assert.throws(() => core.normalizeBaseURL("ftp://localhost:20128"), /http or https/)
  assert.throws(() => core.normalizeBaseURL("http://user:pass@localhost:20128"), /credentials/)
  assert.throws(() => core.normalizeBaseURL("http://localhost:20128/v1?x=1"), /query string/)
  assert.throws(() => core.normalizeBaseURL("http://localhost:20128/v1#frag"), /query string/)
  assert.throws(() => core.normalizeBaseURL("not a url"), /valid http/)
  assert.equal(core.originOf("http://localhost:20128/v1"), "http://localhost:20128")
  assert.equal(core.originOf("nope"), null)
})

await check("settings default to localhost and roundtrip normalized hidden models at mode 600", () => {
  assert.deepEqual(core.readSettings(paths), core.emptySettings())
  assert.equal(core.readSettings(paths).baseURL, "http://localhost:20128/v1")
  core.writeSettings(
    { version: 1, baseURL: "http://127.0.0.1:20128", hiddenModels: [" b ", "a", "a", "", 42] },
    paths,
  )
  assert.equal(statSync(paths.settingsPath).mode & 0o777, 0o600)
  assert.equal(core.readSettings(paths).baseURL, "http://127.0.0.1:20128/v1")
  assert.deepEqual(core.readSettings(paths).hiddenModels, ["a", "b"])
  assert.equal(core.normalizeSettings({ baseURL: "ftp://bad" }).baseURL, core.DEFAULT_BASE_URL)
  writeFileSync(paths.settingsPath, "{ broken")
  assert.throws(() => core.readSettings(paths), /not valid JSON/)
  assert.deepEqual(core.tryReadSettings(paths), core.emptySettings())
  core.writeSettings(core.emptySettings(), paths)
})

await check("selectPickerModels excludes hidden models", () => {
  const models = [{ id: "a" }, { id: "b" }, { id: "c" }]
  assert.deepEqual(
    core.selectPickerModels(models, { hiddenModels: ["b"] }).map((m) => m.id),
    ["a", "c"],
  )
  assert.deepEqual(core.selectPickerModels(models, {}).map((m) => m.id), ["a", "b", "c"])
})

await check("key storage trims, writes mode 600, masks, rejects invalid values, and supports env fallback", () => {
  assert.throws(() => core.sanitizeKey("  "), /must not be empty/)
  assert.throws(() => core.sanitizeKey("a\nb"), /single line/)
  assert.throws(() => core.sanitizeKey("x".repeat(600)), /too long/)
  assert.equal(core.readKey(paths), null)
  const key = "sk-omniroute-0123456789abcdef0123456789abcdef"
  core.writeKey(`  ${key}\n`, paths)
  assert.equal(statSync(paths.keyPath).mode & 0o777, 0o600)
  assert.equal(readFileSync(paths.keyPath, "utf8"), key)
  assert.equal(core.maskKey(key), `${key.slice(0, 6)}…${key.slice(-4)} (${key.length} chars)`)
  assert.equal(core.maskKey("short"), "••••• (5 chars)")
  assert.equal(core.maskKey(null), null)
  core.deleteKey(paths)
  assert.equal(core.readKey(paths), null)
  assert.equal(existsSync(paths.keyPath), false)
  process.env.OMNIROUTE_API_KEY = "env-key"
  assert.equal(core.readKey(paths), null)
  assert.equal(core.readKey(paths, { allowEnv: true }), "env-key")
  core.writeKey(key, paths)
  assert.equal(core.readKey(paths, { allowEnv: true }), key)
  delete process.env.OMNIROUTE_API_KEY
  core.deleteKey(paths)
})

await check("normalizeModel maps limits, modalities, tools, effort tiers, and release date", () => {
  const claude = core.normalizeModel(modelsPayload.data[0])
  assert.equal(claude.id, "cc/claude-opus-4-6")
  assert.equal(claude.name, "Claude Opus 4.6")
  assert.equal(claude.context, 200000)
  assert.equal(claude.output, 64000)
  assert.deepEqual(claude.input, ["text", "image"])
  assert.equal(claude.tools, true)
  assert.deepEqual(claude.reasoning, ["low", "medium", "high", "max"])
  assert.equal(claude.released, "2026-02-05")

  const codex = core.normalizeModel(modelsPayload.data[1])
  assert.equal(codex.context, 400000)
  assert.equal(codex.output, core.DEFAULT_OUTPUT_LIMIT)
  assert.deepEqual(codex.input, ["text"])
  assert.deepEqual(codex.reasoning, ["none", "low", "medium", "high", "xhigh"])

  const mini = core.normalizeModel(modelsPayload.data[4])
  assert.equal(mini.tools, false)
  assert.equal(mini.context, core.DEFAULT_CONTEXT_LIMIT)
  assert.equal(mini.output, core.DEFAULT_OUTPUT_LIMIT)
  assert.equal(mini.name, "GPT-4o mini")
  assert.equal(core.normalizeModel({ id: "  " }), null)
})

await check("isChatModel keeps chat and untyped models and drops other surfaces", () => {
  assert.equal(core.isChatModel({ id: "a" }), true)
  assert.equal(core.isChatModel({ id: "a", type: "chat" }), true)
  assert.equal(core.isChatModel({ id: "a", type: "image" }), false)
  assert.equal(core.isChatModel({ id: "a", type: "embedding" }), false)
})

await check("reasoningLevelsFor maps prefixed and bare model families conservatively", () => {
  assert.deepEqual(core.reasoningLevelsFor("routerplus/deepseek/deepseek-v4.1-flash-1214"), [
    "none",
    "low",
    "medium",
    "high",
    "max",
  ])
  assert.deepEqual(core.reasoningLevelsFor("deepseek/deepseek-v4.1-flash"), [
    "none",
    "low",
    "medium",
    "high",
    "max",
  ])
  assert.deepEqual(core.reasoningLevelsFor("cc/claude-opus-4-6"), ["low", "medium", "high", "max"])
  assert.deepEqual(core.reasoningLevelsFor("codex/gpt-5.5"), [
    "none",
    "low",
    "medium",
    "high",
    "xhigh",
  ])
  assert.deepEqual(core.reasoningLevelsFor("unc/turboderp/Qwen3.8-27B-exl3"), [
    "none",
    "low",
    "medium",
    "xhigh",
  ])
  assert.deepEqual(core.reasoningLevelsFor("google/gemini-2.5-pro"), ["low", "medium", "high"])
  assert.deepEqual(core.reasoningLevelsFor("z-ai/glm-5.3"), ["low", "high", "max"])
  assert.deepEqual(core.reasoningLevelsFor("openai/gpt-4o"), [])
  assert.deepEqual(core.reasoningLevelsFor("claude-haiku-4-5"), [])
  assert.deepEqual(core.reasoningLevelsFor("auto/best-coding"), [])
  assert.deepEqual(core.reasoningLevelsFor(""), [])
})

await check("normalizeModel falls back to family heuristics only for reasoning-capable models without tiers", () => {
  const heuristic = core.normalizeModel({
    id: "routerplus/deepseek/deepseek-v4.1-flash-1214",
    capabilities: { tool_calling: true, reasoning: true },
  })
  assert.deepEqual(heuristic.reasoning, ["none", "low", "medium", "high", "max"])
  assert.equal(heuristic.reasoningCapable, true)

  const declared = core.normalizeModel({
    id: "routerplus/deepseek/deepseek-v4.1-flash-1214",
    capabilities: { reasoning: true, effort_tiers: ["low", "high"] },
  })
  assert.deepEqual(declared.reasoning, ["low", "high"], "declared effort_tiers win")

  const emptyDeclared = core.normalizeModel({
    id: "deepseek/deepseek-v4.1-flash",
    capabilities: { reasoning: true, effort_tiers: [] },
  })
  assert.deepEqual(emptyDeclared.reasoning, ["none", "low", "medium", "high", "max"])

  const notReasoning = core.normalizeModel({
    id: "deepseek/deepseek-v4.1-flash",
    capabilities: { reasoning: false },
  })
  assert.deepEqual(notReasoning.reasoning, [])
  assert.equal(notReasoning.reasoningCapable, false)

  const nonReasoningFamily = core.normalizeModel({
    id: "openai/gpt-4o",
    capabilities: { reasoning: true },
  })
  assert.deepEqual(nonReasoningFamily.reasoning, [])

  const unknownFamily = core.normalizeModel({
    id: "vendor/mystery-model",
    capabilities: { reasoning: true },
  })
  assert.deepEqual(unknownFamily.reasoning, [])

  const silentCaps = core.normalizeModel({ id: "deepseek/deepseek-v4.1-flash" })
  assert.deepEqual(silentCaps.reasoning, ["none", "low", "medium", "high", "max"])
  assert.equal(silentCaps.reasoningCapable, true)

  const storedHeuristic = core.normalizeStoredModel({
    id: "routerplus/deepseek/deepseek-v4.1-flash-1214",
    reasoning: [],
    reasoningCapable: true,
  })
  assert.deepEqual(storedHeuristic.reasoning, ["none", "low", "medium", "high", "max"])
  assert.equal(storedHeuristic.reasoningCapable, true)
})

await check("parseModels accepts OpenAI, bare-array, and models envelopes and dedupes", () => {
  const models = core.parseModels(modelsPayload)
  assert.deepEqual(models.map((m) => m.id), ["cc/claude-opus-4-6", "codex/gpt-5.5", "gpt-4o-mini"])
  assert.equal(models.find((m) => m.id === "cc/claude-opus-4-6").name, "Claude Opus 4.6")
  assert.deepEqual(core.parseModels([{ id: "x" }]).map((m) => m.id), ["x"])
  assert.deepEqual(core.parseModels({ models: [{ id: "y" }] }).map((m) => m.id), ["y"])
  assert.throws(() => core.parseModels({ nope: true }), /no models array/)
})

await check("cache roundtrips normalized models at mode 600 and loadCatalog falls back to stale cache", async () => {
  core.writeCache({ fetchedAt: 1000, models: core.parseModels(modelsPayload) }, paths)
  assert.equal(statSync(paths.cachePath).mode & 0o777, 0o600)
  const cached = core.readCache(paths)
  assert.equal(cached.models.length, 3)
  assert.equal(cached.models[0].tools, true)
  assert.equal(core.cacheIsFresh(cached, 1000, 1500), true)
  assert.equal(core.cacheIsFresh(cached, 1000, 3000), false)

  let calls = 0
  const fresh = await core.loadCatalog({
    key: "k",
    baseURL: "http://gw.example/v1",
    paths,
    ttlMs: 10_000,
    now: 1500,
    fetchImpl: async () => {
      calls += 1
      return jsonResponse({ data: [{ id: "new/model" }] })
    },
  })
  assert.equal(calls, 0, "a fresh cache must not hit the network")
  assert.equal(fresh.stale, false)
  assert.equal(fresh.models.length, 3)

  const stale = await core.loadCatalog({
    key: "k",
    baseURL: "http://gw.example/v1",
    paths,
    ttlMs: 10_000,
    now: 20_000,
    fetchImpl: async () => {
      calls += 1
      return jsonResponse({ error: { message: "gateway down" } }, 503)
    },
  })
  assert.equal(calls, 1)
  assert.equal(stale.stale, true)
  assert.equal(stale.models.length, 3, "stale cache is kept when the gateway is offline")
  assert.match(stale.error, /gateway down/)

  const refreshed = await core.loadCatalog({
    key: "k",
    baseURL: "http://gw.example/v1",
    paths,
    ttlMs: 10_000,
    now: 30_000,
    fetchImpl: async () => {
      calls += 1
      return jsonResponse({ data: [{ id: "new/model", context_length: 64000 }] })
    },
  })
  assert.equal(calls, 2)
  assert.equal(refreshed.stale, false)
  assert.deepEqual(refreshed.models.map((m) => m.id), ["new/model"])

  const emptyPaths = core.pathsForHome(join(home, "empty"))
  const none = await core.loadCatalog({
    key: "k",
    baseURL: "http://gw.example/v1",
    paths: emptyPaths,
    fetchImpl: async () => {
      throw new Error("offline")
    },
  })
  assert.equal(none.stale, true)
  assert.deepEqual(none.models, [])
  assert.match(none.error, /offline/)

  // Without a key the catalog never hits the network: cache or empty, no error.
  let anonymousCalls = 0
  const anonymous = await core.loadCatalog({
    key: null,
    baseURL: "http://gw.example/v1",
    paths: emptyPaths,
    fetchImpl: async () => {
      anonymousCalls += 1
      throw new Error("should not be called")
    },
  })
  assert.equal(anonymousCalls, 0)
  assert.deepEqual(anonymous.models, [])
  assert.equal(anonymous.error, null)

  core.deleteCache(paths)
  assert.equal(core.readCache(paths), null)
  assert.equal(existsSync(paths.cachePath), false)
})

await check("normalizeUsage keeps personal limits and provider quota snapshots", () => {
  const payload = {
    allowed: true,
    personal: {
      enabled: true,
      dailySpentUsd: 1.25,
      dailyLimitUsd: 5,
      dailyResetAtIso: "2026-12-30T00:00:00.000Z",
      weeklySpentUsd: 8,
      weeklyLimitUsd: 20,
      weeklyResetAtIso: "2027-01-05T00:00:00.000Z",
      fiveHourSpentUsd: 0.4,
      fiveHourLimitUsd: 2,
      fiveHourResetAtIso: "2026-12-29T16:00:00.000Z",
      dailyExceeded: false,
      weeklyExceeded: false,
    },
    provider: {
      connectionId: "conn-claude",
      provider: "claude",
      plan: "max",
      quotas: {
        "session (5h)": { used: 60, total: 100, remaining: 40, remainingPercentage: 40, resetAt: "2026-12-29T18:00:00.000Z" },
        "weekly (7d)": { used: 20, total: 100, remaining: 80, remainingPercentage: 80, resetAt: "2027-01-04T00:00:00.000Z" },
      },
      quotaWindowThresholds: { "weekly (7d)": 25 },
    },
    providers: [
      {
        connectionId: "conn-claude",
        provider: "claude",
        plan: "max",
        quotas: {
          "session (5h)": { used: 60, total: 100, remaining: 40, remainingPercentage: 40, resetAt: "2026-12-29T18:00:00.000Z" },
        },
        quotaWindowThresholds: { "weekly (7d)": 25 },
      },
      {
        connectionId: "conn-codex",
        provider: "codex",
        plan: "pro",
        quotas: { weekly: { usedPercentage: 35, resetAt: "2027-01-04T00:00:00.000Z" } },
      },
    ],
  }
  const usage = core.normalizeUsage(payload)
  assert.equal(usage.allowed, true)
  assert.equal(usage.personal.dailySpentUsd, 1.25)
  assert.equal(usage.personal.dailyLimitUsd, 5)
  assert.equal(usage.personal.fiveHourLimitUsd, 2)
  assert.equal(usage.providers.length, 2)
  assert.equal(usage.providers[0].provider, "claude")
  assert.equal(usage.providers[0].plan, "max")
  assert.equal(usage.providers[0].quotas["session (5h)"].used, 60)
  assert.equal(usage.providers[0].quotaWindowThresholds["weekly (7d)"], 25)
  assert.equal(usage.providers[1].quotas.weekly.usedPercentage, 35)
  assert.equal(usage.provider.provider, "claude")

  const disabled = core.normalizeUsage({ allowed: false, error: { message: "Usage command is disabled for this API key." } })
  assert.deepEqual(disabled, {
    allowed: false,
    error: "Usage command is disabled for this API key.",
    status: 403,
  })
  assert.equal(core.normalizeUsage({ nope: true }), null)
  assert.equal(core.normalizeUsage(null), null)
})

await check("fetchUsage distinguishes disabled (403), rejected (401), and allowed responses", async () => {
  const disabled = await core.fetchUsage("sk-x", {
    baseURL: "http://gw.example/v1",
    fetchImpl: async (url) => {
      assert.equal(String(url), "http://gw.example/api/usage/om-usage?format=json")
      return jsonResponse({ allowed: false, error: { message: "Usage command is disabled for this API key." } }, 403)
    },
  })
  assert.equal(disabled.allowed, false)
  assert.equal(disabled.status, 403)
  assert.match(disabled.error, /disabled/)

  await assert.rejects(
    () =>
      core.fetchUsage("sk-bad", {
        baseURL: "http://gw.example/v1",
        fetchImpl: async () => jsonResponse({ allowed: false, error: { message: "Usage command requires an authenticated API key." } }, 401),
      }),
    (error) => error instanceof core.OmniRouteError && error.status === 401,
  )

  const allowed = await core.fetchUsage("sk-x", {
    baseURL: "http://gw.example/v1",
    fetchImpl: async () =>
      jsonResponse({
        allowed: true,
        personal: null,
        provider: null,
        providers: [{ connectionId: "c1", provider: "claude", plan: null, quotas: { weekly: { used: 1, total: 2 } } }],
      }),
  })
  assert.equal(allowed.allowed, true)
  assert.equal(allowed.personal, null)
  assert.equal(allowed.providers.length, 1)
})

await check("usageWindows maps personal spend and provider quotas onto OpenChamber windows", () => {
  const usage = core.normalizeUsage({
    allowed: true,
    personal: {
      enabled: true,
      dailySpentUsd: 1.25,
      dailyLimitUsd: 5,
      dailyResetAtIso: "2026-12-30T00:00:00.000Z",
      weeklySpentUsd: 8,
      weeklyLimitUsd: 20,
      weeklyResetAtIso: "2027-01-05T00:00:00.000Z",
      fiveHourSpentUsd: 0.4,
      fiveHourLimitUsd: 2,
      fiveHourResetAtIso: "2026-12-29T16:00:00.000Z",
    },
    providers: [
      {
        connectionId: "conn-claude",
        provider: "claude",
        plan: "max",
        quotas: {
          "session (5h)": { used: 60, total: 100, remaining: 40, remainingPercentage: 40, resetAt: "2026-12-29T18:00:00.000Z" },
          "weekly (7d)": { used: 20, total: 100, remaining: 80, remainingPercentage: 80, resetAt: "2027-01-04T00:00:00.000Z" },
        },
      },
      {
        connectionId: "conn-codex",
        provider: "codex",
        plan: "pro",
        quotas: { weekly: { usedPercentage: 35, resetAt: "2027-01-04T00:00:00.000Z" } },
      },
    ],
  })
  const windows = core.usageWindows(usage)
  assert.equal(windows.Daily.usedPercent, 25)
  assert.equal(windows.Daily.valueLabel, "$1.25 of $5.00")
  assert.deepEqual(windows.Daily.value, { kind: "spend", spent: 1.25, limit: 5 })
  assert.equal(windows.Daily.windowSeconds, 86400)
  assert.equal(windows.Daily.resetAt, Date.parse("2026-12-30T00:00:00.000Z"))
  assert.equal(windows.Weekly.usedPercent, 40)
  assert.equal(windows["5-hour"].usedPercent, 20)
  assert.equal(windows["Claude session (5h)"].usedPercent, 60)
  assert.equal(windows["Claude session (5h)"].valueLabel, "60 / 100")
  assert.equal(windows["Claude session (5h)"].windowSeconds, 18000)
  assert.equal(windows["Claude weekly (7d)"].usedPercent, 20)
  assert.equal(windows["Codex weekly"].usedPercent, 35)
  assert.equal(windows["Codex weekly"].windowSeconds, 604800)
  assert.equal(windows["Codex weekly"].resetAt, Date.parse("2027-01-04T00:00:00.000Z"))

  assert.equal(core.usageWindows({ allowed: false, error: "disabled", status: 403 }), null)
  assert.equal(core.usageWindows({ allowed: true, personal: null, providers: [] }), null)
  assert.equal(core.usageWindows(null), null)

  // Personal limits disabled => no personal windows even if numbers are present.
  const disabledPersonal = core.usageWindows({
    allowed: true,
    personal: { enabled: false, dailySpentUsd: 1, dailyLimitUsd: 5 },
    providers: [],
  })
  assert.equal(disabledPersonal, null)
})

await check("usageWindows caps at 32 windows and disambiguates duplicate provider labels", () => {
  const providers = []
  for (let i = 0; i < 40; i += 1) {
    providers.push({
      connectionId: `conn-${i}`,
      provider: "claude",
      quotas: { "session (5h)": { usedPercentage: 10 + i } },
    })
  }
  const windows = core.usageWindows({ allowed: true, personal: null, providers })
  assert.equal(Object.keys(windows).length, 32)
  assert.ok(windows["Claude session (5h)"])
  assert.ok(windows["Claude session (5h) · conn-1"])
})

await check("extractApiError reads OpenAI-style and flat error payloads", () => {
  const openai = core.extractApiError({ error: { message: "bad key", type: "auth" } }, 401, "req-1")
  assert.equal(openai.message, "bad key")
  assert.equal(openai.errorType, "auth")
  assert.equal(openai.status, 401)
  assert.equal(openai.requestId, "req-1")
  const flat = core.extractApiError({ error: "nope" }, 500)
  assert.equal(flat.message, "nope")
  assert.equal(flat.errorType, null)
  const empty = core.extractApiError(null, 502)
  assert.equal(empty.message, "HTTP 502")
})

for (const line of results) console.log(line)
console.log(`\n${results.length} core checks passed`)
