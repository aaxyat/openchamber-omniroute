// OmniRoute — host service half.
//
// Owns the API key (~/.config/opencode/omniroute-key, mode 0600), non-secret
// settings (~/.config/opencode/omniroute.json), the model catalog cache
// (~/.cache/omniroute/catalog.json), connection verification, a one-shot test
// call, and OpenChamber's quota protocol.
//
// The host spawns this on the first serviceRequest with
// OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN in the env. The
// sandboxed panel reaches it only through the host's loopback proxy.

import http from "node:http"

import {
  CACHE_PATH,
  CACHE_TTL_MS,
  DEFAULT_BASE_URL,
  KEY_PATH,
  OmniRouteError,
  PROVIDER_ID,
  PROVIDER_NAME,
  SERVICE_TIMEOUT_MS,
  SETTINGS_PATH,
  catalogSnapshot,
  deleteCache,
  deleteKey,
  fetchModels,
  fetchUsage,
  loadCatalog,
  maskKey,
  normalizeBaseURL,
  readKey,
  readSettings,
  refreshCatalog,
  requestJson,
  sanitizeKey,
  selectPickerModels,
  usageWindows,
  writeCache,
  writeKey,
  writeSettings,
} from "../plugin/core.js"

const PORT = Number(process.env.OPENCHAMBER_SERVICE_PORT)
const TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN ?? ""

if (!Number.isInteger(PORT) || PORT <= 0 || !TOKEN) {
  console.error("OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required")
  process.exit(1)
}

const TIMEOUT_MS = Number(process.env.OMNIROUTE_TIMEOUT_MS) || SERVICE_TIMEOUT_MS
const TEST_TIMEOUT_MS = Number(process.env.OMNIROUTE_TEST_TIMEOUT_MS) || 30000
const USAGE_CACHE_MS = 10_000
const TEST_PROMPT = "Reply with exactly: OMNIROUTE OK"
const TEST_MAX_TOKENS = 64
const MAX_ERROR_TEXT = 240

class RequestError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

// Short-lived memo so state reads triggered by model toggles do not hammer
// om-usage. Failures are memoized too; force bypasses it.
let usageCache = null

async function readUsage(key, baseURL, { force = false } = {}) {
  if (
    !force &&
    usageCache &&
    usageCache.key === key &&
    usageCache.baseURL === baseURL &&
    Date.now() - usageCache.at < USAGE_CACHE_MS
  ) {
    if (usageCache.error) throw usageCache.error
    return usageCache.usage
  }
  try {
    const usage = await fetchUsage(key, { baseURL, timeout: TIMEOUT_MS })
    usageCache = { key, baseURL, at: Date.now(), usage, error: null }
    return usage
  } catch (error) {
    usageCache = { key, baseURL, at: Date.now(), usage: null, error }
    throw error
  }
}

function headerValue(headers, name) {
  try {
    return headers?.get?.(name) ?? null
  } catch {
    return null
  }
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === "") return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

async function stateResponse() {
  const settings = readSettings()
  const key = readKey()
  const hidden = new Set(settings.hiddenModels)

  const catalog = await loadCatalog({
    key,
    baseURL: settings.baseURL,
    timeout: TIMEOUT_MS,
    ttlMs: CACHE_TTL_MS,
  })

  let usage = null
  let usageError = null
  let usageStatus = "none"
  if (key) {
    try {
      const result = await readUsage(key, settings.baseURL)
      if (result.allowed) {
        usage = result
        usageStatus = "ok"
      } else {
        usageStatus = "disabled"
        usageError = result.error
      }
    } catch (error) {
      usageStatus = "error"
      usageError = messageOf(error)
    }
  }

  const picker = new Set(selectPickerModels(catalog.models, settings).map((model) => model.id))
  const models = catalog.models.map((model) => ({
    ...model,
    vision: model.input.includes("image"),
    hidden: hidden.has(model.id),
    registered: picker.has(model.id),
  }))

  return {
    version: 1,
    providerID: PROVIDER_ID,
    providerName: PROVIDER_NAME,
    baseURL: settings.baseURL,
    configured: Boolean(key),
    key: {
      present: Boolean(key),
      mask: maskKey(key),
      path: KEY_PATH,
    },
    usage,
    usageError,
    usageStatus,
    models,
    catalog: {
      fetchedAt: catalog.fetchedAt,
      stale: catalog.stale,
      error: catalog.error,
      count: models.length,
      hiddenCount: models.filter((model) => model.hidden).length,
      registeredCount: picker.size,
    },
    paths: {
      settings: SETTINGS_PATH,
      key: KEY_PATH,
      cache: CACHE_PATH,
    },
  }
}

function rejectKeyError(error) {
  if (!(error instanceof OmniRouteError)) return null
  const status = error.status
  const rejected = status === 401 || status === 403
  const code = error.errorType ? ` ${error.errorType}` : ""
  const suffix = status ? ` (HTTP ${status}${code})` : ""
  if (rejected) {
    return new RequestError(400, `OmniRoute rejected the key${suffix}: ${error.message}`)
  }
  return new RequestError(502, `Could not verify the key with OmniRoute${suffix}: ${error.message}`)
}

async function saveKey(body) {
  let candidate
  try {
    candidate = sanitizeKey(body.key)
  } catch (error) {
    throw new RequestError(400, messageOf(error))
  }

  let baseURL
  try {
    baseURL = body.baseURL === undefined || body.baseURL === null || body.baseURL === ""
      ? readSettings().baseURL
      : normalizeBaseURL(body.baseURL)
  } catch (error) {
    throw new RequestError(400, messageOf(error))
  }

  let models
  try {
    models = await fetchModels(candidate, { baseURL, timeout: TIMEOUT_MS })
  } catch (error) {
    const rejection = rejectKeyError(error)
    if (rejection) throw rejection
    throw new RequestError(502, `Could not verify the key: ${messageOf(error)}`)
  }

  const settings = readSettings()
  writeSettings({ ...settings, baseURL })
  writeKey(candidate)
  writeCache({ fetchedAt: Date.now(), models })
  usageCache = null

  // Best effort: read usage right away so the panel shows it on save.
  try {
    const usage = await readUsage(candidate, baseURL, { force: true })
    usageCache = { key: candidate, baseURL, at: Date.now(), usage, error: null }
  } catch {}

  return { ok: true, state: await stateResponse() }
}

async function updateConfig(body) {
  let baseURL
  try {
    baseURL = normalizeBaseURL(body.baseURL)
  } catch (error) {
    throw new RequestError(400, messageOf(error))
  }
  const settings = readSettings()
  if (settings.baseURL !== baseURL) deleteCache()
  writeSettings({ ...settings, baseURL })
  usageCache = null
  const key = readKey()
  if (key) {
    await refreshCatalog({ key, baseURL, timeout: TIMEOUT_MS }).catch(() => {})
  }
  return { ok: true, state: await stateResponse() }
}

async function verifyKey() {
  const key = readKey()
  if (!key) throw new RequestError(400, "No API key saved")
  const baseURL = readSettings().baseURL
  try {
    const models = await fetchModels(key, { baseURL, timeout: TIMEOUT_MS })
    writeCache({ fetchedAt: Date.now(), models })
    usageCache = null
    try {
      const usage = await readUsage(key, baseURL, { force: true })
      usageCache = { key, baseURL, at: Date.now(), usage, error: null }
    } catch {}
    return { ok: true, state: await stateResponse() }
  } catch (error) {
    return {
      ok: false,
      error: messageOf(error),
      status: error instanceof OmniRouteError ? error.status : null,
      errorType: error instanceof OmniRouteError ? error.errorType : null,
      requestId: error instanceof OmniRouteError ? error.requestId : null,
      state: await stateResponse(),
    }
  }
}

async function removeKey() {
  deleteKey()
  deleteCache()
  usageCache = null
  return { ok: true, state: await stateResponse() }
}

async function refreshCatalogRoute() {
  const settings = readSettings()
  const key = readKey()
  try {
    await refreshCatalog({ key, baseURL: settings.baseURL, timeout: TIMEOUT_MS })
  } catch (error) {
    throw new RequestError(502, `Catalog refresh failed: ${messageOf(error)}`)
  }
  return { ok: true, state: await stateResponse() }
}

async function setModelHidden(body) {
  const modelId = typeof body.modelId === "string" ? body.modelId.trim() : ""
  if (!modelId) throw new RequestError(400, "modelId is required")
  if (typeof body.hidden !== "boolean") throw new RequestError(400, "hidden must be a boolean")
  const known = catalogSnapshot().models
  if (!known.some((model) => model.id === modelId)) {
    throw new RequestError(400, `Unknown model "${modelId}"`)
  }
  const settings = readSettings()
  const hidden = new Set(settings.hiddenModels)
  if (body.hidden) hidden.add(modelId)
  else hidden.delete(modelId)
  writeSettings({ ...settings, hiddenModels: [...hidden] })
  return { ok: true, hidden: body.hidden, state: await stateResponse() }
}

function pickTestModel(requested) {
  const known = catalogSnapshot().models
  if (typeof requested === "string" && requested.trim()) {
    const id = requested.trim()
    if (!known.some((model) => model.id === id)) {
      throw new RequestError(400, `Unknown model "${id}"`)
    }
    return id
  }
  const settings = readSettings()
  const hidden = new Set(settings.hiddenModels)
  const visible = known.find((model) => !hidden.has(model.id))
  return visible?.id ?? known[0]?.id ?? null
}

async function testCall(body) {
  const key = readKey()
  if (!key) throw new RequestError(400, "Add an OmniRoute API key first")
  const model = pickTestModel(body.model)
  if (!model) throw new RequestError(400, "No models available — refresh the catalog first")
  const baseURL = readSettings().baseURL
  const started = Date.now()
  try {
    const { payload, headers } = await requestJson(`${baseURL}/chat/completions`, {
      key,
      method: "POST",
      timeout: TEST_TIMEOUT_MS,
      headers: { "x-title": "OpenChamber OmniRoute" },
      body: {
        model,
        max_tokens: TEST_MAX_TOKENS,
        messages: [{ role: "user", content: TEST_PROMPT }],
      },
    })
    const message = payload?.choices?.[0]?.message?.content
    const usage = payload?.usage ?? {}
    return {
      ok: true,
      model,
      text: typeof message === "string" ? message.trim().slice(0, 500) : "",
      promptTokens: finiteOrNull(usage.prompt_tokens),
      completionTokens: finiteOrNull(usage.completion_tokens),
      totalTokens: finiteOrNull(usage.total_tokens),
      costUsd: finiteOrNull(usage.cost),
      provider: headerValue(headers, "x-omniroute-provider"),
      upstreamModel: headerValue(headers, "x-omniroute-model"),
      requestId: headerValue(headers, "x-request-id"),
      latencyMs: Date.now() - started,
    }
  } catch (error) {
    if (error instanceof OmniRouteError) {
      return {
        ok: false,
        model,
        error: error.message,
        errorType: error.errorType,
        status: error.status,
        requestId: error.requestId,
        latencyMs: Date.now() - started,
      }
    }
    throw error
  }
}

async function quotaResponse(raw) {
  let wire
  try {
    wire = JSON.parse(raw)
  } catch {
    return { ok: false, error: { message: "malformed quota request", status: 400 } }
  }
  if (wire?.v !== 1 || wire?.method !== "usage.read") {
    return { ok: false, error: { message: "unsupported quota method", status: 400 } }
  }
  const key = readKey()
  if (!key) {
    return {
      ok: true,
      data: { ok: true, configured: false, planLabel: PROVIDER_NAME, usage: null },
    }
  }
  const baseURL = readSettings().baseURL
  try {
    const usage = await readUsage(key, baseURL, { force: true })
    if (!usage.allowed) {
      return {
        ok: true,
        data: {
          ok: true,
          configured: true,
          error: `OmniRoute usage is disabled for this API key: ${usage.error}`.slice(0, MAX_ERROR_TEXT),
          planLabel: PROVIDER_NAME,
          usage: null,
        },
      }
    }
    const windows = usageWindows(usage)
    if (!windows) {
      return {
        ok: true,
        data: {
          ok: true,
          configured: true,
          error:
            "No usage data available yet: this key has no personal limits and OmniRoute has no cached provider quotas",
          planLabel: PROVIDER_NAME,
          usage: null,
        },
      }
    }
    return {
      ok: true,
      data: { ok: true, configured: true, planLabel: PROVIDER_NAME, usage: { windows } },
    }
  } catch (error) {
    const status = error instanceof OmniRouteError && error.status ? ` (HTTP ${error.status})` : ""
    return {
      ok: true,
      data: {
        ok: true,
        configured: true,
        error: `OmniRoute usage read failed${status}: ${messageOf(error)}`.slice(0, MAX_ERROR_TEXT),
        planLabel: PROVIDER_NAME,
        usage: null,
      },
    }
  }
}

// ---------------------------------------------------------------------------
// HTTP

function json(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on("data", (chunk) => {
      size += chunk.length
      if (size > 256 * 1024) {
        reject(new RequestError(413, "body too large"))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}

async function parseJsonBody(req) {
  const raw = await readBody(req)
  if (!raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("expected object")
    return parsed
  } catch {
    throw new RequestError(400, "Invalid JSON body")
  }
}

const server = http.createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    json(res, 401, { error: "unauthorized" })
    return
  }
  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  const parts = url.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part))

  try {
    if (parts.length === 1 && parts[0] === "health" && req.method === "GET") {
      json(res, 200, { ok: true, pid: process.pid })
      return
    }
    if (parts.length === 1 && parts[0] === "state" && req.method === "GET") {
      json(res, 200, await stateResponse())
      return
    }
    if (parts.length === 1 && parts[0] === "key") {
      if (req.method === "POST") {
        json(res, 200, await saveKey(await parseJsonBody(req)))
        return
      }
      if (req.method === "DELETE") {
        json(res, 200, await removeKey())
        return
      }
    }
    if (parts.length === 1 && parts[0] === "config" && req.method === "PUT") {
      json(res, 200, await updateConfig(await parseJsonBody(req)))
      return
    }
    if (parts.length === 1 && parts[0] === "verify" && req.method === "POST") {
      json(res, 200, await verifyKey())
      return
    }
    if (parts.length === 2 && parts[0] === "catalog" && parts[1] === "refresh" && req.method === "POST") {
      json(res, 200, await refreshCatalogRoute())
      return
    }
    if (parts.length === 2 && parts[0] === "models" && parts[1] === "hidden" && req.method === "PUT") {
      json(res, 200, await setModelHidden(await parseJsonBody(req)))
      return
    }
    if (parts.length === 1 && parts[0] === "test" && req.method === "POST") {
      json(res, 200, await testCall(await parseJsonBody(req)))
      return
    }
    if (parts.length === 1 && parts[0] === "quota" && req.method === "POST") {
      json(res, 200, await quotaResponse(await readBody(req)))
      return
    }
    json(res, 404, { error: "not-found" })
  } catch (error) {
    if (error instanceof RequestError) {
      json(res, error.status, { error: error.message })
      return
    }
    const message = error instanceof Error ? error.message : "service error"
    const status = /already exists|must|required|cannot be changed|invalid/i.test(message) ? 400 : 500
    json(res, status, { error: message })
  }
})

server.listen(PORT, "127.0.0.1")

const shutdown = () => server.close(() => process.exit(0))
process.on("SIGTERM", shutdown)
process.on("SIGINT", shutdown)
