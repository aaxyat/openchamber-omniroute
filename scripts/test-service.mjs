// Service-side tests: the real service process talks over HTTP to a mock
// OmniRoute gateway and asserts key files, settings, catalog cache, test
// calls, and OpenChamber's quota protocol.
// Run: node scripts/test-service.mjs

import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import http from "node:http"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { quotaProviderSchemasV1 } from "@openchamber/sdk/schemas"

const usageReadSchema = quotaProviderSchemasV1.data["usage.read"]
const projectDir = fileURLToPath(new URL("..", import.meta.url))
const home = mkdtempSync(join(tmpdir(), "omniroute-service-test-"))
const configDir = join(home, ".config", "opencode")
mkdirSync(configDir, { recursive: true })

const KEY = "sk-omniroute-0123456789abcdef0123456789abcdef"
const KEY_TWO = "sk-omniroute-fedcba9876543210fedcba9876543210"

const modelsPayload = {
  object: "list",
  data: [
    {
      id: "cc/claude-opus-4-6",
      object: "model",
      owned_by: "claude",
      display_name: "Claude Opus 4.6",
      context_length: 200000,
      max_output_tokens: 64000,
      input_modalities: ["text", "image"],
      output_modalities: ["text"],
      capabilities: { tool_calling: true, reasoning: true, vision: true, effort_tiers: ["low", "medium", "high", "max"] },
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
  ],
}

const goodUsage = {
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
}

const stub = {
  modelsFail: false,
  modelsCalls: 0,
  usageCalls: 0,
  usageMode: "ok",
  chatFail: false,
  lastAuth: null,
  lastChat: null,
  lastModelsPath: null,
}

const stubServer = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  const send = (status, body, headers = {}) => {
    if (typeof body === "string") {
      res.writeHead(status, { "content-type": "text/html", ...headers })
      res.end(body)
      return
    }
    res.writeHead(status, { "content-type": "application/json", ...headers })
    res.end(JSON.stringify(body))
  }
  let raw = ""
  req.on("data", (chunk) => (raw += chunk))
  req.on("end", () => {
    const auth = req.headers.authorization ?? null
    const token = auth?.startsWith("Bearer ") ? auth.slice(7) : null
    if (url.pathname.endsWith("/models")) {
      stub.modelsCalls += 1
      stub.lastAuth = auth
      stub.lastModelsPath = url.pathname
      if (token !== KEY && token !== KEY_TWO) {
        return send(401, { error: { message: "invalid api key", type: "auth" } }, { "x-request-id": "req-unauth" })
      }
      if (stub.modelsFail) {
        return send(503, { error: { message: "catalog unavailable" } }, { "x-request-id": "req-models-fail" })
      }
      return send(200, modelsPayload)
    }
    if (url.pathname === "/api/usage/om-usage") {
      stub.usageCalls += 1
      stub.lastAuth = auth
      if (token !== KEY && token !== KEY_TWO) {
        return send(401, { allowed: false, error: { message: "Usage command requires an authenticated API key." } })
      }
      if (stub.usageMode === "disabled") {
        return send(403, { allowed: false, error: { message: "Usage command is disabled for this API key." } })
      }
      if (stub.usageMode === "empty") {
        return send(200, { allowed: true, personal: null, provider: null, providers: [] })
      }
      if (stub.usageMode === "fail") {
        return send(500, { error: { message: "usage ledger unavailable" } })
      }
      return send(200, goodUsage)
    }
    if (url.pathname.endsWith("/chat/completions") && req.method === "POST") {
      if (token !== KEY && token !== KEY_TWO) {
        return send(401, { error: { message: "invalid api key", type: "auth" } })
      }
      let body = null
      try {
        body = JSON.parse(raw)
      } catch {}
      stub.lastChat = body
      if (stub.chatFail) {
        return send(
          429,
          { error: { message: "Rate limit exceeded", type: "rate_limit" } },
          { "x-request-id": "req-chat-fail" },
        )
      }
      return send(
        200,
        {
          id: "chatcmpl-1",
          object: "chat.completion",
          model: body?.model,
          choices: [{ index: 0, message: { role: "assistant", content: "OMNIROUTE OK" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
        },
        {
          "x-request-id": "req-chat-ok",
          "x-omniroute-provider": "claude",
          "x-omniroute-model": body?.model,
        },
      )
    }
    return send(404, { error: "unexpected" })
  })
})
await new Promise((resolve) => stubServer.listen(0, "127.0.0.1", resolve))
const stubPort = stubServer.address().port
const apiBase = `http://127.0.0.1:${stubPort}/v1`
const altBase = `http://127.0.0.1:${stubPort}/alt`

const PORT = 59000 + Math.floor(Math.random() * 1500)
const TOKEN = "omniroute-test-token"
const child = spawn(process.execPath, ["service/main.js"], {
  cwd: projectDir,
  env: {
    ...process.env,
    HOME: home,
    OPENCHAMBER_SERVICE_PORT: String(PORT),
    OPENCHAMBER_SERVICE_TOKEN: TOKEN,
    OMNIROUTE_TIMEOUT_MS: "1500",
    OMNIROUTE_TEST_TIMEOUT_MS: "3000",
  },
  stdio: ["ignore", "pipe", "pipe"],
})
let stderr = ""
child.stderr.on("data", (chunk) => {
  stderr += chunk.toString()
})
let exited = null
child.on("exit", (code, signal) => {
  exited = { code, signal }
})

async function waitForHealth() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (exited) throw new Error(`service exited early (${exited.code}/${exited.signal}). stderr: ${stderr}`)
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/health`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      })
      if (response.ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`service never became healthy. stderr: ${stderr}`)
}

const call = async (path, { method = "GET", body, token = TOKEN } = {}) => {
  const response = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  })
  const text = await response.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {}
  return { status: response.status, json, text }
}

const results = []
const check = async (name, fn) => {
  await fn()
  results.push(`  ok    ${name}`)
}

const settingsPath = join(configDir, "omniroute.json")
const keyPath = join(configDir, "omniroute-key")
const cachePath = join(home, ".cache", "omniroute", "catalog.json")

try {
  await waitForHealth()

  await check("health and state require the service bearer token", async () => {
    assert.equal((await fetch(`http://127.0.0.1:${PORT}/health`)).status, 401)
    assert.equal((await call("/state", { token: null })).status, 401)
    const health = await call("/health")
    assert.equal(health.status, 200)
    assert.equal(health.json.ok, true)
  })

  await check("empty state reports not configured with the default localhost base URL", async () => {
    const state = await call("/state")
    assert.equal(state.status, 200)
    assert.equal(state.json.providerID, "omniroute")
    assert.equal(state.json.providerName, "OmniRoute")
    assert.equal(state.json.baseURL, "http://localhost:20128/v1")
    assert.equal(state.json.configured, false)
    assert.equal(state.json.key.present, false)
    assert.equal(state.json.key.path, keyPath)
    assert.equal(state.json.usage, null)
    assert.equal(state.json.usageError, null)
    assert.equal(state.json.usageStatus, "none")
    assert.deepEqual(state.json.models, [])
    assert.equal(state.json.catalog.error, null, "no key means no network probe on an empty setup")
    assert.equal(state.json.paths.settings, settingsPath)
    assert.equal(state.json.paths.cache, cachePath)
    assert.equal(stub.modelsCalls, 0)
  })

  await check("saving a key rejects bad input, refuses a rejected key, and validates a good one", async () => {
    const empty = await call("/key", { method: "POST", body: { key: "   ", baseURL: apiBase } })
    assert.equal(empty.status, 400)
    assert.equal(existsSync(keyPath), false)

    const badBase = await call("/key", { method: "POST", body: { key: KEY, baseURL: "ftp://bad" } })
    assert.equal(badBase.status, 400)
    assert.match(badBase.json.error, /http or https/)
    assert.equal(existsSync(keyPath), false)

    const bad = await call("/key", { method: "POST", body: { key: "sk-wrong", baseURL: apiBase } })
    assert.equal(bad.status, 400)
    assert.match(bad.json.error, /rejected the key/i)
    assert.match(bad.json.error, /auth/)
    assert.equal(existsSync(keyPath), false, "a refused key must not be stored")
    assert.equal(bad.text.includes("sk-wrong"), false)

    const saved = await call("/key", { method: "POST", body: { key: ` ${KEY} `, baseURL: apiBase } })
    assert.equal(saved.status, 200)
    assert.equal(saved.json.ok, true)
    assert.equal(statSync(keyPath).mode & 0o777, 0o600)
    assert.equal(readFileSync(keyPath, "utf8"), KEY)
    assert.equal(statSync(settingsPath).mode & 0o777, 0o600)
    assert.equal(JSON.parse(readFileSync(settingsPath, "utf8")).baseURL, apiBase)
    assert.equal(saved.json.state.configured, true)
    assert.equal(saved.json.state.baseURL, apiBase)
    assert.equal(saved.json.state.key.present, true)
    assert.match(saved.json.state.key.mask, /\(45 chars\)$/)
    assert.equal(saved.text.includes(KEY), false, "raw key must never appear in a response")
    assert.equal(stub.lastAuth, `Bearer ${KEY}`)
    assert.ok(stub.modelsCalls >= 1)
    assert.deepEqual(saved.json.state.models.map((m) => m.id), ["cc/claude-opus-4-6", "codex/gpt-5.5"])
    const claude = saved.json.state.models.find((m) => m.id === "cc/claude-opus-4-6")
    assert.equal(claude.vision, true)
    assert.equal(claude.tools, true)
    assert.deepEqual(claude.reasoning, ["low", "medium", "high", "max"])
    assert.equal(claude.hidden, false)
    assert.equal(claude.registered, true)
    const codex = saved.json.state.models.find((m) => m.id === "codex/gpt-5.5")
    assert.equal(codex.output, 32768)
    assert.equal(codex.vision, false)
    assert.deepEqual(
      codex.reasoning,
      ["none", "low", "medium", "high", "xhigh"],
      "reasoning without effort_tiers falls back to the family heuristic",
    )
    assert.equal(saved.json.state.catalog.count, 2)
    assert.equal(saved.json.state.catalog.registeredCount, 2)
    assert.equal(saved.json.state.usageStatus, "ok")
    assert.equal(saved.json.state.usage.allowed, true)
    assert.equal(saved.json.state.usage.personal.dailySpentUsd, 1.25)
    assert.equal(saved.json.state.usage.providers.length, 2)
    assert.equal(JSON.stringify(saved.json.state).includes(KEY), false)
    assert.equal(statSync(cachePath).mode & 0o777, 0o600)
  })

  await check("hidden-model toggles persist to settings mode 600 and update state", async () => {
    const hidden = await call("/models/hidden", {
      method: "PUT",
      body: { modelId: "codex/gpt-5.5", hidden: true },
    })
    assert.equal(hidden.status, 200)
    assert.equal(hidden.json.hidden, true)
    assert.deepEqual(JSON.parse(readFileSync(settingsPath, "utf8")), {
      version: 1,
      baseURL: apiBase,
      hiddenModels: ["codex/gpt-5.5"],
    })
    assert.equal(hidden.json.state.catalog.hiddenCount, 1)
    assert.equal(hidden.json.state.catalog.registeredCount, 1)
    assert.equal(hidden.json.state.models.find((m) => m.id === "codex/gpt-5.5").hidden, true)
    assert.equal(hidden.json.state.models.find((m) => m.id === "codex/gpt-5.5").registered, false)

    const unknown = await call("/models/hidden", { method: "PUT", body: { modelId: "nope/nope", hidden: true } })
    assert.equal(unknown.status, 400)
    const badBody = await call("/models/hidden", {
      method: "PUT",
      body: { modelId: "codex/gpt-5.5", hidden: "yes" },
    })
    assert.equal(badBody.status, 400)

    const shown = await call("/models/hidden", {
      method: "PUT",
      body: { modelId: "codex/gpt-5.5", hidden: false },
    })
    assert.equal(shown.status, 200)
    assert.equal(shown.json.state.catalog.hiddenCount, 0)
  })

  await check("catalog refresh picks up new chat models and surfaces failures", async () => {
    modelsPayload.data.push({
      id: "new/model-x",
      display_name: "New Model X",
      context_length: 200000,
      max_output_tokens: 16000,
      input_modalities: ["text"],
      output_modalities: ["text"],
    })
    try {
      const refreshed = await call("/catalog/refresh", { method: "POST" })
      assert.equal(refreshed.status, 200)
      assert.equal(refreshed.json.ok, true)
      assert.equal(refreshed.json.state.catalog.count, 3)
      assert.ok(refreshed.json.state.models.some((m) => m.id === "new/model-x"))

      stub.modelsFail = true
      const failed = await call("/catalog/refresh", { method: "POST" })
      assert.equal(failed.status, 502)
      assert.match(failed.json.error, /Catalog refresh failed/)
      assert.match(failed.json.error, /catalog unavailable/)
    } finally {
      stub.modelsFail = false
      modelsPayload.data = modelsPayload.data.filter((m) => m.id !== "new/model-x")
    }
  })

  await check("test call sends a 64-token request and reports tokens, route, and request id", async () => {
    const result = await call("/test", { method: "POST", body: {} })
    assert.equal(result.status, 200)
    assert.equal(result.json.ok, true)
    assert.equal(result.json.model, "cc/claude-opus-4-6")
    assert.equal(result.json.text, "OMNIROUTE OK")
    assert.equal(result.json.promptTokens, 12)
    assert.equal(result.json.completionTokens, 3)
    assert.equal(result.json.totalTokens, 15)
    assert.equal(result.json.provider, "claude")
    assert.equal(result.json.upstreamModel, "cc/claude-opus-4-6")
    assert.equal(result.json.requestId, "req-chat-ok")
    assert.ok(result.json.latencyMs >= 0)
    assert.equal(stub.lastChat.model, "cc/claude-opus-4-6")
    assert.equal(stub.lastChat.max_tokens, 64)
    assert.equal(stub.lastChat.messages.length, 1)
    assert.equal(result.text.includes(KEY), false)

    const explicit = await call("/test", { method: "POST", body: { model: "codex/gpt-5.5" } })
    assert.equal(explicit.json.ok, true)
    assert.equal(stub.lastChat.model, "codex/gpt-5.5")

    const unknown = await call("/test", { method: "POST", body: { model: "nope/nope" } })
    assert.equal(unknown.status, 400)
  })

  await check("test call surfaces OmniRoute error types without throwing", async () => {
    stub.chatFail = true
    const failed = await call("/test", { method: "POST", body: {} })
    stub.chatFail = false
    assert.equal(failed.status, 200)
    assert.equal(failed.json.ok, false)
    assert.equal(failed.json.model, "cc/claude-opus-4-6")
    assert.equal(failed.json.errorType, "rate_limit")
    assert.equal(failed.json.status, 429)
    assert.equal(failed.json.requestId, "req-chat-fail")
    assert.match(failed.json.error, /Rate limit exceeded/)
  })

  await check("quota wire maps personal and provider quotas into OpenChamber's schema", async () => {
    const ok = await call("/quota", {
      method: "POST",
      body: { v: 1, requestId: "q1", method: "usage.read", provider: "omniroute", input: {} },
    })
    assert.equal(ok.status, 200)
    assert.equal(ok.json.ok, true)
    const parsed = usageReadSchema.parse(ok.json.data)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.configured, true)
    assert.equal(parsed.planLabel, "OmniRoute")
    assert.equal(parsed.usage.windows.Daily.value.kind, "spend")
    assert.equal(parsed.usage.windows.Daily.value.spent, 1.25)
    assert.equal(parsed.usage.windows.Daily.value.limit, 5)
    assert.equal(parsed.usage.windows.Daily.usedPercent, 25)
    assert.equal(parsed.usage.windows.Daily.valueLabel, "$1.25 of $5.00")
    assert.equal(parsed.usage.windows.Weekly.usedPercent, 40)
    assert.equal(parsed.usage.windows["5-hour"].usedPercent, 20)
    assert.equal(parsed.usage.windows["Claude session (5h)"].usedPercent, 60)
    assert.equal(parsed.usage.windows["Claude weekly (7d)"].usedPercent, 20)
    assert.equal(parsed.usage.windows["Codex weekly"].usedPercent, 35)
    assert.equal(stub.lastAuth, `Bearer ${KEY}`)

    stub.usageMode = "disabled"
    const disabled = await call("/quota", {
      method: "POST",
      body: { v: 1, requestId: "q2", method: "usage.read", provider: "omniroute", input: {} },
    })
    stub.usageMode = "ok"
    const parsedDisabled = usageReadSchema.parse(disabled.json.data)
    assert.equal(parsedDisabled.ok, true)
    assert.equal(parsedDisabled.configured, true)
    assert.equal(parsedDisabled.usage, null)
    assert.match(parsedDisabled.error, /usage is disabled/i)
    assert.match(parsedDisabled.error, /allowUsageCommand|Usage command is disabled/)

    stub.usageMode = "empty"
    const empty = await call("/quota", {
      method: "POST",
      body: { v: 1, requestId: "q3", method: "usage.read", provider: "omniroute", input: {} },
    })
    stub.usageMode = "ok"
    const parsedEmpty = usageReadSchema.parse(empty.json.data)
    assert.equal(parsedEmpty.ok, true)
    assert.equal(parsedEmpty.usage, null)
    assert.match(parsedEmpty.error, /No usage data available yet/)

    stub.usageMode = "fail"
    const down = await call("/quota", {
      method: "POST",
      body: { v: 1, requestId: "q4", method: "usage.read", provider: "omniroute", input: {} },
    })
    stub.usageMode = "ok"
    const parsedDown = usageReadSchema.parse(down.json.data)
    assert.equal(parsedDown.ok, true)
    assert.equal(parsedDown.configured, true)
    assert.equal(parsedDown.usage, null)
    assert.match(parsedDown.error, /usage read failed/)
    assert.match(parsedDown.error, /HTTP 500/)

    const malformed = await call("/quota", { method: "POST", body: "{" })
    assert.equal(malformed.status, 200)
    assert.equal(malformed.json.ok, false)
    const unsupported = await call("/quota", { method: "POST", body: { v: 1, method: "other" } })
    assert.equal(unsupported.json.ok, false)
  })

  await check("verify reports success, disabled usage, and a failed catalog check", async () => {
    const ok = await call("/verify", { method: "POST" })
    assert.equal(ok.status, 200)
    assert.equal(ok.json.ok, true)
    assert.equal(ok.json.state.configured, true)
    assert.equal(ok.json.state.usageStatus, "ok")

    stub.usageMode = "disabled"
    const disabled = await call("/verify", { method: "POST" })
    stub.usageMode = "ok"
    assert.equal(disabled.status, 200)
    assert.equal(disabled.json.ok, true, "the key is still valid when usage is disabled")
    assert.equal(disabled.json.state.usageStatus, "disabled")
    assert.match(disabled.json.state.usageError, /disabled/i)

    stub.modelsFail = true
    const failed = await call("/verify", { method: "POST" })
    stub.modelsFail = false
    assert.equal(failed.status, 200)
    assert.equal(failed.json.ok, false)
    assert.equal(failed.json.status, 503)
    assert.match(failed.json.error, /catalog unavailable/)
  })

  await check("updating the base URL persists it and refreshes the catalog from the new URL", async () => {
    const bad = await call("/config", { method: "PUT", body: { baseURL: "not a url" } })
    assert.equal(bad.status, 400)

    const updated = await call("/config", { method: "PUT", body: { baseURL: altBase } })
    assert.equal(updated.status, 200)
    assert.equal(updated.json.ok, true)
    assert.equal(updated.json.state.baseURL, `${altBase}/v1`)
    assert.equal(JSON.parse(readFileSync(settingsPath, "utf8")).baseURL, `${altBase}/v1`)
    assert.equal(stub.lastModelsPath, "/alt/v1/models")
    assert.equal(updated.json.state.catalog.count, 2)
  })

  await check("removing the key clears state and disables key-dependent routes", async () => {
    const removed = await call("/key", { method: "DELETE" })
    assert.equal(removed.status, 200)
    assert.equal(removed.json.ok, true)
    assert.equal(existsSync(keyPath), false)
    assert.equal(removed.json.state.configured, false)
    assert.equal(removed.json.state.key.present, false)
    assert.equal(removed.json.state.usage, null)
    assert.equal(removed.json.state.usageError, null)
    assert.equal(removed.json.state.usageStatus, "none")
    assert.equal(removed.text.includes(KEY), false)
    assert.equal(existsSync(cachePath), false, "removing the key clears the gateway catalog cache")
    assert.deepEqual(removed.json.state.models, [])

    const noKeyTest = await call("/test", { method: "POST", body: {} })
    assert.equal(noKeyTest.status, 400)
    assert.match(noKeyTest.json.error, /Add an OmniRoute API key/)

    const noKeyVerify = await call("/verify", { method: "POST" })
    assert.equal(noKeyVerify.status, 400)

    const noKeyQuota = await call("/quota", {
      method: "POST",
      body: { v: 1, requestId: "q5", method: "usage.read", provider: "omniroute", input: {} },
    })
    const parsed = usageReadSchema.parse(noKeyQuota.json.data)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.configured, false)
    assert.equal(parsed.usage, null)
  })

  await check("a replacement key is validated and stored", async () => {
    const saved = await call("/key", { method: "POST", body: { key: KEY_TWO, baseURL: apiBase } })
    assert.equal(saved.status, 200)
    assert.equal(readFileSync(keyPath, "utf8"), KEY_TWO)
    assert.equal(stub.lastAuth, `Bearer ${KEY_TWO}`)
    assert.equal(saved.text.includes(KEY_TWO), false)
  })

  for (const line of results) console.log(line)
  console.log(`\n${results.length} service checks passed`)
} finally {
  child.kill("SIGTERM")
  stubServer.close()
}
