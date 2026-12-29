// Shared settings, key, catalog, and OmniRoute API logic for both halves of
// the OmniRoute extension (host service and OpenCode plugin).

import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export const PROVIDER_ID = "omniroute"
export const PROVIDER_NAME = "OmniRoute"
export const DEFAULT_BASE_URL = "http://localhost:20128/v1"
export const SETTINGS_VERSION = 1
export const CACHE_TTL_MS = 6 * 60 * 60 * 1000
export const SERVICE_TIMEOUT_MS = 7000
export const PLUGIN_TIMEOUT_MS = 3500
export const DEFAULT_CONTEXT_LIMIT = 128000
export const DEFAULT_OUTPUT_LIMIT = 32768
export const USAGE_PATH = "/api/usage/om-usage?format=json"

export function pathsForHome(home = homedir()) {
  const configDir = join(home, ".config", "opencode")
  const cacheDir = join(home, ".cache", "omniroute")
  return {
    configDir,
    settingsPath: join(configDir, "omniroute.json"),
    keyPath: join(configDir, "omniroute-key"),
    cacheDir,
    cachePath: join(cacheDir, "catalog.json"),
  }
}

export const PATHS = pathsForHome()
export const SETTINGS_PATH = PATHS.settingsPath
export const KEY_PATH = PATHS.keyPath
export const CACHE_DIR = PATHS.cacheDir
export const CACHE_PATH = PATHS.cachePath

function atomicWrite(path, text, mode = 0o600) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  writeFileSync(temp, text, { mode })
  chmodSync(temp, mode)
  renameSync(temp, path)
  chmodSync(path, mode)
}

// ---------------------------------------------------------------------------
// Base URL — OmniRoute is self-hosted, so the gateway URL is user config.
// Accepts a bare origin (http://localhost:20128) or an explicit /v1 base and
// normalises to the OpenAI-compatible base URL.

export function normalizeBaseURL(raw) {
  const value = String(raw ?? "").trim()
  if (!value) throw new Error("Base URL must not be empty")
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error("Base URL must be a valid http(s) URL")
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Base URL must use http or https")
  }
  if (url.username || url.password) {
    throw new Error("Base URL must not include credentials")
  }
  if (url.search || url.hash) {
    throw new Error("Base URL must not include a query string or fragment")
  }
  let pathname = url.pathname.replace(/\/+$/, "")
  if (!pathname) pathname = "/v1"
  else if (!pathname.endsWith("/v1")) pathname = `${pathname}/v1`
  url.pathname = pathname
  url.search = ""
  url.hash = ""
  return url.toString().replace(/\/+$/, "")
}

export function originOf(baseURL) {
  try {
    return new URL(baseURL).origin
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Settings (~/.config/opencode/omniroute.json) — non-secret, mode 600.

export function emptySettings() {
  return { version: SETTINGS_VERSION, baseURL: DEFAULT_BASE_URL, hiddenModels: [] }
}

export function normalizeSettings(parsed) {
  const settings = emptySettings()
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return settings
  if (typeof parsed.baseURL === "string" && parsed.baseURL.trim()) {
    try {
      settings.baseURL = normalizeBaseURL(parsed.baseURL)
    } catch {
      settings.baseURL = DEFAULT_BASE_URL
    }
  }
  const list = Array.isArray(parsed.hiddenModels) ? parsed.hiddenModels : []
  settings.hiddenModels = [
    ...new Set(list.filter((id) => typeof id === "string" && id.trim()).map((id) => id.trim())),
  ].sort()
  return settings
}

export function readSettings(paths = PATHS) {
  let text
  try {
    text = readFileSync(paths.settingsPath, "utf8")
  } catch (error) {
    if (error?.code === "ENOENT") return emptySettings()
    throw error
  }
  try {
    return normalizeSettings(JSON.parse(text))
  } catch (error) {
    throw new Error(`${paths.settingsPath} is not valid JSON: ${error.message}`)
  }
}

export function tryReadSettings(paths = PATHS) {
  try {
    return readSettings(paths)
  } catch {
    return emptySettings()
  }
}

export function writeSettings(settings, paths = PATHS) {
  const next = normalizeSettings(settings)
  atomicWrite(paths.settingsPath, `${JSON.stringify(next, null, 2)}\n`, 0o600)
  return next
}

// Which catalog models the OpenCode provider exposes: every non-hidden model.
export function selectPickerModels(models, settings) {
  const hidden = new Set(Array.isArray(settings?.hiddenModels) ? settings.hiddenModels : [])
  return (Array.isArray(models) ? models : []).filter((model) => !hidden.has(model.id))
}

// ---------------------------------------------------------------------------
// API key (~/.config/opencode/omniroute-key) — mode 600, one line.

export function sanitizeKey(raw) {
  const value = String(raw ?? "").trim()
  if (!value) throw new Error("API key must not be empty")
  if (/[\r\n]/.test(value)) throw new Error("API key must be a single line")
  if (value.length > 512) throw new Error("API key is too long")
  return value
}

export function readKey(paths = PATHS, { allowEnv = false } = {}) {
  try {
    const value = readFileSync(paths.keyPath, "utf8").trim()
    if (value.length > 0) return value
  } catch {}
  if (allowEnv) {
    const fromEnv = String(process.env.OMNIROUTE_API_KEY ?? "").trim()
    if (fromEnv.length > 0) return fromEnv
  }
  return null
}

export function writeKey(key, paths = PATHS) {
  const value = sanitizeKey(key)
  atomicWrite(paths.keyPath, value, 0o600)
  return paths.keyPath
}

export function deleteKey(paths = PATHS) {
  try {
    unlinkSync(paths.keyPath)
  } catch (error) {
    if (error?.code !== "ENOENT") throw error
  }
}

export function maskKey(key) {
  if (!key) return null
  if (key.length <= 8) return `${"•".repeat(key.length)} (${key.length} chars)`
  return `${key.slice(0, 6)}…${key.slice(-4)} (${key.length} chars)`
}

// ---------------------------------------------------------------------------
// Models — OmniRoute's GET /v1/models returns OpenAI-style entries enriched
// with context_length, max_output_tokens, modalities, and capabilities
// (tool_calling, vision, reasoning, thinking, effort_tiers).

function positiveInt(...values) {
  for (const value of values) {
    const number = Number(value)
    if (Number.isFinite(number) && number > 0) return Math.max(1, Math.floor(number))
  }
  return null
}

function finiteNonNegative(value) {
  if (value === null || value === undefined || value === "") return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

export function normalizeModalities(list) {
  const values = new Set(Array.isArray(list) ? list : [])
  const out = ["text"]
  if (values.has("image")) out.push("image")
  return out
}

// OmniRoute's catalog has a `type` surface (chat, audio, embedding, image,
// moderation, music, rerank, video). Models without a type are chat.
export function isChatModel(raw) {
  const type = typeof raw?.type === "string" ? raw.type.trim().toLowerCase() : ""
  return !type || type === "chat"
}

// OmniRoute publishes `capabilities.effort_tiers` when it knows a model's
// reasoning-effort levels. Manual custom models and some synced rows carry
// `reasoning: true` without tiers; for those, fall back to the same family
// map the RouterPlus extension uses (conservative: only known reasoning
// families get levels, everything else gets none).
const EFFORT_NONE_LOW_MEDIUM_HIGH = ["none", "low", "medium", "high"]
const EFFORT_NONE_LOW_MEDIUM_HIGH_MAX = ["none", "low", "medium", "high", "max"]
const EFFORT_LOW_MEDIUM_HIGH = ["low", "medium", "high"]
const EFFORT_LOW_MEDIUM_HIGH_MAX = ["low", "medium", "high", "max"]

// Returns the effort levels for one candidate id, or null when the id is not
// a known family (so the caller can try a shorter suffix). An empty array is
// an explicit "known non-reasoning model".
function familyLevels(id) {
  if (id.startsWith("claude-")) {
    if (id === "claude-haiku-4-5") return []
    if (id === "claude-haiku-5-5" || id === "claude-sonnet-5" || id === "claude-opus-5") {
      return ["none", ...EFFORT_LOW_MEDIUM_HIGH_MAX]
    }
    if (id.startsWith("claude-fable-") || /^claude-(opus|sonnet|haiku)-5/.test(id)) {
      return [...EFFORT_LOW_MEDIUM_HIGH_MAX]
    }
    if (/^claude-(opus|sonnet)-4-[678]$/.test(id)) return [...EFFORT_LOW_MEDIUM_HIGH_MAX]
    return []
  }

  // DeepSeek hybrid chat (V3.1) and V4.x, prefixed or bare.
  if (id.startsWith("deepseek/") || id.startsWith("deepseek-")) {
    return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]
  }

  if (id.startsWith("gpt-")) {
    if (id.startsWith("gpt-4")) return []
    if (id.startsWith("gpt-5.4") || id.startsWith("gpt-5.5")) {
      return ["none", "low", "medium", "high", "xhigh"]
    }
    if (id.startsWith("gpt-5.6") || id.startsWith("gpt-6")) {
      return ["none", "low", "medium", "high", "xhigh", "max"]
    }
    if (id.startsWith("gpt-5")) return ["minimal", "low", "medium", "high"]
    return []
  }
  if (
    id === "openai/gpt-oss-120b" ||
    id === "openai/gpt-oss-20b" ||
    id === "gpt-oss-120b" ||
    id === "gpt-oss-20b"
  ) {
    return [...EFFORT_LOW_MEDIUM_HIGH]
  }

  const gemini = id.startsWith("google/gemini-")
    ? id.slice("google/".length)
    : id.startsWith("gemini-")
      ? id
      : null
  if (gemini) {
    if (gemini.startsWith("gemini-2.5")) return [...EFFORT_LOW_MEDIUM_HIGH]
    if (gemini === "gemini-3-flash-preview" || gemini === "gemini-3.1-flash-lite") {
      return ["none", "minimal", "low", "medium", "high"]
    }
    if (gemini === "gemini-3.5-flash" || gemini === "gemini-3.5-flash-lite") {
      return ["minimal", "low", "medium", "high"]
    }
    if (gemini.startsWith("gemini-3")) return [...EFFORT_LOW_MEDIUM_HIGH]
    return null
  }
  if (id.startsWith("google/gemma-4") || id.startsWith("gemma-4")) {
    return [...EFFORT_NONE_LOW_MEDIUM_HIGH]
  }

  const glm = id.startsWith("z-ai/glm-")
    ? id.slice("z-ai/".length)
    : id.startsWith("glm-")
      ? id
      : null
  if (glm) {
    if (glm.startsWith("glm-5.3") || glm === "glm-5.4") return ["low", "high", "max"]
    if (glm.startsWith("glm-5")) return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]
    return null
  }

  const kimi = id.startsWith("moonshotai/kimi-")
    ? id.slice("moonshotai/".length)
    : id.startsWith("morph/kimi-")
      ? id.slice("morph/".length)
      : id.startsWith("kimi-")
        ? id
        : null
  if (kimi) {
    if (kimi.includes("k3")) return ["none", "low", "high", "max"]
    return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]
  }

  const minimax = id.startsWith("minimax/")
    ? id.slice("minimax/".length)
    : id.startsWith("minimax-")
      ? id
      : null
  if (minimax) {
    if (minimax === "minimax-m3") return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]
    if (minimax === "minimax-m3.1-flash") return ["low", "medium", "high", "xhigh", "max"]
    return null
  }

  const grok = id.startsWith("x-ai/grok-")
    ? id.slice("x-ai/".length)
    : id.startsWith("grok-")
      ? id
      : null
  if (grok) {
    if (grok === "grok-4.5") return [...EFFORT_LOW_MEDIUM_HIGH]
    if (grok === "grok-4.6") return ["low", "medium", "high", "xhigh"]
    return [...EFFORT_LOW_MEDIUM_HIGH]
  }

  const qwen = id.startsWith("qwen/")
    ? id.slice("qwen/".length)
    : id.startsWith("qwen")
      ? id
      : null
  if (qwen) {
    if (qwen.startsWith("qwen3-vl-")) return [] // instruct models do not think
    if (qwen.startsWith("qwen3.8-27b")) return ["none", "low", "medium", "xhigh"]
    if (qwen === "qwen4-35b-a3b") return ["none", "low", "high", "xhigh"]
    if (qwen.startsWith("qwen3") || qwen.startsWith("qwen4")) {
      return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]
    }
    return null
  }

  if (id.startsWith("meta/muse-") || id.startsWith("muse-")) {
    return ["low", "medium", "high", "xhigh"]
  }
  if (id === "mistral-large-4") return [...EFFORT_LOW_MEDIUM_HIGH]
  if (id === "tencent/hy4" || id === "hy4") return ["none", "low", "high"]
  if (id.startsWith("inclusionai/ling-") || id.startsWith("ling-")) {
    return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]
  }
  if (id.startsWith("xiaomi/mimo-") || id.startsWith("mimo-")) {
    return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]
  }
  if (id === "nvidia/nemotron-3-ultra-550b-a55b" || id === "nemotron-3-ultra-550b-a55b") {
    return ["none", "medium", "high"]
  }
  if (id.startsWith("nvidia/nemotron-3.5") || id.startsWith("nemotron-3.5")) {
    return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]
  }
  if (id === "reflection/beam-1.0-501b-a23b" || id === "beam-1.0-501b-a23b") {
    return ["low", "medium", "high", "xhigh", "max"]
  }
  if (
    id === "thinkingmachines/inkling-2-mini" ||
    id === "harness-hub/inkling-2-mini-pi-adapted" ||
    id === "inkling-2-mini"
  ) {
    return ["none", "minimal", "low", "medium", "high", "max"]
  }
  if (id === "thinkingmachines/inkling-2-small" || id === "inkling-2-small") {
    return ["minimal", "low", "medium", "high", "max"]
  }
  if (id === "particle-ai/particle-1" || id === "particle-1") {
    return ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
  }
  if (id === "ibm-granite/granite-4.2-8b" || id === "granite-4.2-8b") {
    return ["none", "low", "high"]
  }
  return null
}

// OmniRoute ids can carry provider/vendor prefixes (`cc/claude-opus-4-6`,
// `routerplus/deepseek/deepseek-v4.1-flash-1214`, `unc/turboderp/Qwen3.8-27B-exl3`).
// Try the full id, then each suffix after dropping leading path segments.
export function reasoningLevelsFor(rawId) {
  const id = String(rawId ?? "").trim().toLowerCase()
  if (!id) return []
  const parts = id.split("/")
  for (let index = 0; index < parts.length; index += 1) {
    const levels = familyLevels(parts.slice(index).join("/"))
    if (levels !== null) return levels
  }
  return []
}

function declaredEffortTiers(caps) {
  if (!Array.isArray(caps.effort_tiers)) return []
  return [
    ...new Set(
      caps.effort_tiers
        .filter((tier) => typeof tier === "string" && tier.trim())
        .map((tier) => tier.trim()),
    ),
  ]
}

// True when OmniRoute says the model reasons, or when it says nothing about
// reasoning at all (then the conservative family map decides).
function isReasoningCapable(caps) {
  if (caps.reasoning === true || caps.thinking === true || caps.supportsThinking === true) {
    return true
  }
  if (caps.reasoning === false || caps.thinking === false || caps.supportsThinking === false) {
    return false
  }
  return true
}

export function normalizeModel(raw) {
  const id = typeof raw?.id === "string" ? raw.id.trim() : ""
  if (!id) return null
  const caps = raw.capabilities && typeof raw.capabilities === "object" ? raw.capabilities : {}
  const context = positiveInt(raw.context_length, raw.max_input_tokens) ?? DEFAULT_CONTEXT_LIMIT
  const output = positiveInt(raw.max_output_tokens) ?? DEFAULT_OUTPUT_LIMIT
  const inputModalities = Array.isArray(raw.input_modalities) ? raw.input_modalities : []
  const vision = inputModalities.includes("image") || caps.vision === true
  const input = vision ? ["text", "image"] : ["text"]
  const tools = caps.tool_calling !== false
  const tiers = declaredEffortTiers(caps)
  const reasoningCapable = tiers.length > 0 || isReasoningCapable(caps)
  const reasoning = tiers.length > 0 ? tiers : reasoningCapable ? reasoningLevelsFor(id) : []
  const releasedRaw =
    typeof raw.release_date === "string"
      ? raw.release_date
      : typeof raw.released === "string"
        ? raw.released
        : null
  const released =
    releasedRaw && Number.isFinite(Date.parse(releasedRaw)) ? releasedRaw : null
  const name =
    typeof raw.display_name === "string" && raw.display_name.trim()
      ? raw.display_name.trim()
      : typeof raw.name === "string" && raw.name.trim()
        ? raw.name.trim()
        : id
  return {
    id,
    name,
    context,
    output,
    input,
    tools,
    reasoning,
    reasoningCapable,
    released,
  }
}

export function parseModels(payload) {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.models)
        ? payload.models
        : null
  if (!list) throw new Error("OmniRoute /v1/models payload has no models array")
  const byId = new Map()
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue
    if (!isChatModel(raw)) continue
    const model = normalizeModel(raw)
    if (model && !byId.has(model.id)) byId.set(model.id, model)
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
}

// Normalizes the compact model shape used by the cache.
export function normalizeStoredModel(raw) {
  const id = typeof raw?.id === "string" ? raw.id.trim() : ""
  if (!id) return null
  const input = normalizeModalities(raw.input)
  const tiers = Array.isArray(raw.reasoning)
    ? [
        ...new Set(
          raw.reasoning
            .filter((tier) => typeof tier === "string" && tier.trim())
            .map((tier) => tier.trim()),
        ),
      ]
    : []
  const reasoningCapable = raw.reasoningCapable === true || tiers.length > 0
  const reasoning = tiers.length > 0 ? tiers : reasoningCapable ? reasoningLevelsFor(id) : []
  const released =
    typeof raw.released === "string" && Number.isFinite(Date.parse(raw.released))
      ? raw.released
      : null
  return {
    id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id,
    context: positiveInt(raw.context) ?? DEFAULT_CONTEXT_LIMIT,
    output: positiveInt(raw.output) ?? DEFAULT_OUTPUT_LIMIT,
    input,
    tools: raw.tools !== false,
    reasoning,
    reasoningCapable,
    released,
  }
}

export function normalizeCatalogList(rawModels) {
  const byId = new Map()
  for (const raw of Array.isArray(rawModels) ? rawModels : []) {
    const model = normalizeStoredModel(raw)
    if (model && !byId.has(model.id)) byId.set(model.id, model)
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
}

export function readCache(paths = PATHS) {
  try {
    const parsed = JSON.parse(readFileSync(paths.cachePath, "utf8"))
    const models = normalizeCatalogList(parsed?.models)
    if (models.length === 0) return null
    return {
      version: 1,
      fetchedAt: Number.isFinite(parsed.fetchedAt) ? parsed.fetchedAt : 0,
      models,
    }
  } catch {
    return null
  }
}

export function writeCache(cache, paths = PATHS) {
  const payload = {
    version: 1,
    fetchedAt: Number.isFinite(cache?.fetchedAt) ? cache.fetchedAt : Date.now(),
    models: normalizeCatalogList(cache?.models),
  }
  atomicWrite(paths.cachePath, `${JSON.stringify(payload)}\n`, 0o600)
  return payload
}

export function deleteCache(paths = PATHS) {
  try {
    unlinkSync(paths.cachePath)
  } catch (error) {
    if (error?.code !== "ENOENT") throw error
  }
}

export function cacheIsFresh(cache, ttlMs = CACHE_TTL_MS, now = Date.now()) {
  return Boolean(
    cache && cache.models.length > 0 && cache.fetchedAt > 0 && now - cache.fetchedAt <= ttlMs,
  )
}

// ---------------------------------------------------------------------------
// OmniRoute HTTP

export class OmniRouteError extends Error {
  constructor(message, { status = null, errorType = null, requestId = null } = {}) {
    super(message)
    this.name = "OmniRouteError"
    this.status = status
    this.errorType = errorType
    this.requestId = requestId
  }
}

export function extractApiError(payload, status = null, requestId = null) {
  const detail = payload?.error && typeof payload.error === "object" ? payload.error : null
  const errorType =
    detail?.type ??
    detail?.code ??
    detail?.metadata?.error_type ??
    detail?.error_type ??
    payload?.error_type ??
    null
  const message =
    detail?.message ??
    (typeof payload?.error === "string" ? payload.error : null) ??
    payload?.message ??
    (status ? `HTTP ${status}` : "request failed")
  return new OmniRouteError(String(message), {
    status: status ?? null,
    errorType: errorType ? String(errorType) : null,
    requestId: requestId ?? null,
  })
}

function trimBase(url) {
  return String(url ?? "").replace(/\/+$/, "")
}

export async function requestJson(
  url,
  { key = null, method = "GET", body = undefined, headers = {}, timeout = SERVICE_TIMEOUT_MS, fetchImpl = fetch } = {},
) {
  const requestHeaders = { accept: "application/json", ...headers }
  if (key) requestHeaders.authorization = `Bearer ${key}`
  if (body !== undefined) requestHeaders["content-type"] = "application/json"
  let response
  try {
    response = await fetchImpl(url, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    })
  } catch (error) {
    const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError"
    throw new OmniRouteError(
      timedOut ? `timed out after ${timeout} ms` : `connection failed: ${error?.message ?? String(error)}`,
    )
  }
  const requestId = response.headers?.get?.("x-request-id") ?? null
  const text = await response.text()
  let payload = null
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }
  if (!response.ok) {
    if (payload) throw extractApiError(payload, response.status, requestId)
    const snippet = text.trim().replace(/\s+/g, " ").slice(0, 200)
    throw new OmniRouteError(`HTTP ${response.status}${snippet ? `: ${snippet}` : ""}`, {
      status: response.status,
      requestId,
    })
  }
  if (payload === null && text.trim()) {
    throw new OmniRouteError("OmniRoute returned invalid JSON", {
      status: response.status,
      requestId,
    })
  }
  return { payload: payload ?? {}, headers: response.headers ?? null, status: response.status }
}

export async function fetchModels(
  key,
  { baseURL = DEFAULT_BASE_URL, timeout = SERVICE_TIMEOUT_MS, fetchImpl = fetch } = {},
) {
  const { payload } = await requestJson(`${trimBase(baseURL)}/models`, { key, timeout, fetchImpl })
  return parseModels(payload)
}

// ---------------------------------------------------------------------------
// Usage — GET <origin>/api/usage/om-usage?format=json with the caller's own
// API key. The key must have allowUsageCommand enabled (off by default); a
// refusal is `{ allowed: false, error: { message } }` with HTTP 403.

function normalizePersonal(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const iso = (value) =>
    typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null
  return {
    enabled: raw.enabled === true,
    dailySpentUsd: finiteNonNegative(raw.dailySpentUsd),
    dailyLimitUsd: finiteNonNegative(raw.dailyLimitUsd),
    dailyResetAtIso: iso(raw.dailyResetAtIso),
    weeklySpentUsd: finiteNonNegative(raw.weeklySpentUsd),
    weeklyLimitUsd: finiteNonNegative(raw.weeklyLimitUsd),
    weeklyResetAtIso: iso(raw.weeklyResetAtIso),
    fiveHourSpentUsd: finiteNonNegative(raw.fiveHourSpentUsd),
    fiveHourLimitUsd: finiteNonNegative(raw.fiveHourLimitUsd),
    fiveHourResetAtIso: iso(raw.fiveHourResetAtIso),
    dailyExceeded: raw.dailyExceeded === true,
    weeklyExceeded: raw.weeklyExceeded === true,
    fiveHourExceeded: raw.fiveHourExceeded === true,
  }
}

function normalizeQuota(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const out = {}
  for (const field of ["used", "total", "remaining", "remainingPercentage", "usedPercentage"]) {
    const value = finiteNonNegative(raw[field])
    if (value !== null) out[field] = value
  }
  if (typeof raw.resetAt === "string" && raw.resetAt.trim()) out.resetAt = raw.resetAt
  else if (typeof raw.resetAt === "number" && Number.isFinite(raw.resetAt)) out.resetAt = raw.resetAt
  if (raw.unlimited === true) out.unlimited = true
  return Object.keys(out).length > 0 ? out : null
}

function normalizeSnapshot(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const provider = typeof raw.provider === "string" ? raw.provider.trim() : ""
  if (!provider) return null
  const quotas = {}
  if (raw.quotas && typeof raw.quotas === "object" && !Array.isArray(raw.quotas)) {
    for (const [name, value] of Object.entries(raw.quotas)) {
      const quota = normalizeQuota(value)
      if (quota) quotas[name] = quota
    }
  }
  const thresholds = {}
  if (raw.quotaWindowThresholds && typeof raw.quotaWindowThresholds === "object") {
    for (const [name, value] of Object.entries(raw.quotaWindowThresholds)) {
      const number = finiteNonNegative(value)
      if (number !== null) thresholds[name] = number
    }
  }
  return {
    connectionId: typeof raw.connectionId === "string" ? raw.connectionId : null,
    provider,
    plan: typeof raw.plan === "string" || typeof raw.plan === "number" ? raw.plan : null,
    quotas,
    quotaWindowThresholds: Object.keys(thresholds).length > 0 ? thresholds : null,
  }
}

export function normalizeUsage(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null
  if (payload.allowed === false) {
    const message =
      payload.error && typeof payload.error === "object" && typeof payload.error.message === "string"
        ? payload.error.message
        : "Usage command is disabled for this API key."
    return { allowed: false, error: message, status: 403 }
  }
  if (payload.allowed !== true) return null
  const personal = normalizePersonal(payload.personal)
  const providers = []
  const list = Array.isArray(payload.providers)
    ? payload.providers
    : payload.provider
      ? [payload.provider]
      : []
  for (const raw of list) {
    const snapshot = normalizeSnapshot(raw)
    if (snapshot) providers.push(snapshot)
  }
  const provider = normalizeSnapshot(payload.provider) ?? providers[0] ?? null
  return { allowed: true, personal, provider, providers }
}

export async function fetchUsage(
  key,
  { baseURL = DEFAULT_BASE_URL, timeout = SERVICE_TIMEOUT_MS, fetchImpl = fetch } = {},
) {
  const origin = originOf(baseURL)
  if (!origin) throw new OmniRouteError("invalid base URL")
  try {
    const { payload } = await requestJson(`${origin}${USAGE_PATH}`, { key, timeout, fetchImpl })
    const usage = normalizeUsage(payload)
    if (!usage) throw new OmniRouteError("OmniRoute returned an unexpected usage payload")
    return usage
  } catch (error) {
    // 403 means the key is valid but allowUsageCommand is off — a structured
    // "disabled" state, not a failed read.
    if (error instanceof OmniRouteError && error.status === 403) {
      return { allowed: false, error: error.message, status: 403 }
    }
    throw error
  }
}

export async function refreshCatalog({
  key = null,
  baseURL = DEFAULT_BASE_URL,
  paths = PATHS,
  timeout = SERVICE_TIMEOUT_MS,
  fetchImpl = fetch,
  now = Date.now(),
} = {}) {
  const models = await fetchModels(key, { baseURL, timeout, fetchImpl })
  return writeCache({ fetchedAt: now, models }, paths)
}

export async function loadCatalog({
  key = null,
  baseURL = DEFAULT_BASE_URL,
  paths = PATHS,
  timeout = SERVICE_TIMEOUT_MS,
  ttlMs = CACHE_TTL_MS,
  force = false,
  now = Date.now(),
  fetchImpl = fetch,
} = {}) {
  const cached = readCache(paths)
  if (!force && cacheIsFresh(cached, ttlMs, now)) {
    return { models: cached.models, fetchedAt: cached.fetchedAt, stale: false, error: null }
  }
  // Without a key there is nothing to authenticate /v1/models with; use the
  // cache (if any) instead of surfacing a guaranteed 401 on an empty setup.
  if (!key) {
    if (cached) return { models: cached.models, fetchedAt: cached.fetchedAt, stale: true, error: null }
    return { models: [], fetchedAt: null, stale: true, error: null }
  }
  try {
    const fresh = await refreshCatalog({ key, baseURL, paths, timeout, fetchImpl, now })
    return { models: fresh.models, fetchedAt: fresh.fetchedAt, stale: false, error: null }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (cached) return { models: cached.models, fetchedAt: cached.fetchedAt, stale: true, error: message }
    return { models: [], fetchedAt: null, stale: true, error: message }
  }
}

// Read-only view of the catalog for synchronous handlers: fresh cache, else
// stale cache, else empty. Never hits the network.
export function catalogSnapshot(paths = PATHS) {
  const cached = readCache(paths)
  if (cached) {
    return {
      models: cached.models,
      fetchedAt: cached.fetchedAt,
      stale: !cacheIsFresh(cached),
      error: null,
    }
  }
  return { models: [], fetchedAt: null, stale: true, error: null }
}

// Usage helpers live in quota.js so the browser bundle can import them.
export { formatUsd, usageWindows } from "./quota.js"
