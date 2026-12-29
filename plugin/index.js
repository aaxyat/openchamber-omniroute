// OmniRoute — OpenCode v2 plugin half.
//
// Registers provider `omniroute` on the OpenAI-compatible runtime pointed at
// the user's OmniRoute gateway (default http://localhost:20128/v1). The API
// key is read from the 0600 key file at transform time (OpenCode never
// resolves {file:...} for providers added through ctx.provider.transform).
// Models come from the gateway's GET /v1/models catalog, cached in
// ~/.cache/omniroute/catalog.json.

import { existsSync, watch } from "node:fs"
import { basename, dirname } from "node:path"

import {
  CACHE_DIR,
  KEY_PATH,
  PLUGIN_TIMEOUT_MS,
  PROVIDER_ID,
  PROVIDER_NAME,
  SETTINGS_PATH,
  loadCatalog,
  readKey,
  selectPickerModels,
  tryReadSettings,
} from "./core.js"

const OPENAI_COMPATIBLE_PACKAGE = "@opencode/ai/providers/openai-compatible"
const RELOAD_DEBOUNCE_MS = 150

async function loadSdk() {
  try {
    return await import("@opencode/plugin")
  } catch {
    return null
  }
}

function modelInfo(sdk, model) {
  const capabilities = {
    tools: model.tools !== false,
    input: model.input,
    output: ["text"],
  }
  const limit = { context: model.context, output: model.output }
  // OpenCode variants merge their settings into the model request options;
  // the OpenAI-compatible runtime sends reasoningEffort as reasoning_effort.
  // OmniRoute publishes the tiers it vouches for in capabilities.effort_tiers.
  const variants = (model.reasoning ?? []).map((level) => ({
    id: level,
    settings: { reasoningEffort: level },
  }))
  const time = { released: model.released ? Date.parse(model.released) : 0 }

  if (!sdk) {
    return {
      id: model.id,
      providerID: PROVIDER_ID,
      modelID: model.id,
      name: model.name,
      capabilities,
      limit,
      variants,
      cost: [],
      time,
      status: "active",
      enabled: true,
    }
  }

  return {
    ...sdk.Model.Info.default(sdk.Provider.ID.make(PROVIDER_ID), sdk.Model.ID.make(model.id)),
    name: model.name,
    capabilities,
    limit,
    variants,
    cost: [],
    time,
  }
}

function providerInfo(sdk, apiKey, apiBase) {
  const overlay = {
    id: PROVIDER_ID,
    name: PROVIDER_NAME,
    package: OPENAI_COMPATIBLE_PACKAGE,
    activation: "enabled",
    settings: {
      baseURL: apiBase,
      apiKey: apiKey ?? "",
    },
  }
  if (!sdk) return overlay
  return {
    ...sdk.Provider.Info.empty(sdk.Provider.ID.make(PROVIDER_ID)),
    ...overlay,
  }
}

function findHeader(headers, name) {
  if (!headers || typeof headers !== "object") return undefined
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower && typeof value === "string" && value.trim()) return value.trim()
  }
  return undefined
}

// OmniRoute accepts `X-Session-Id` (or `x_session_id`) as a sticky session key
// for external session affinity. OpenCode v2 already sets `X-Session-Id` and
// `x-session-affinity` on every session model request to the session's stable
// SessionAffinity id (parentID ?? fork.sessionID ?? id). This hook guarantees
// the canonical lowercase `x-session-id` reaches OmniRoute even if a host
// stops sending it.
export function ensureOmniRouteSessionHeader(request) {
  if (!request || typeof request !== "object") return request
  const providerID = request.model?.providerID
  if (providerID !== undefined && providerID !== PROVIDER_ID) return request
  const headers =
    request.headers && typeof request.headers === "object"
      ? request.headers
      : (request.headers = {})
  if (findHeader(headers, "x-session-id")) return request
  const preferred =
    findHeader(headers, "x-session-affinity") ??
    findHeader(headers, "x-opencode-session-id") ??
    (typeof request.sessionID === "string" ? request.sessionID : "")
  const clean = String(preferred).replace(/[^\x20-\x7e]/g, "").slice(0, 256)
  if (!clean) return request
  headers["x-session-id"] = clean
  return request
}

export default {
  id: PROVIDER_ID,
  async setup(ctx) {
    const sdk = await loadSdk()

    const load = () => {
      const settings = tryReadSettings()
      return loadCatalog({
        key: readKey(undefined, { allowEnv: true }),
        baseURL: settings.baseURL,
        timeout: PLUGIN_TIMEOUT_MS,
      })
    }

    let catalog = await load()

    await ctx.provider.transform((editor) => {
      const settings = tryReadSettings()
      const key = readKey(undefined, { allowEnv: true }) ?? ""
      const info = providerInfo(sdk, key, settings.baseURL)

      editor.update(PROVIDER_ID, (provider) => {
        provider.name = info.name
        provider.package = info.package
        provider.activation = "enabled"
        provider.canonical = undefined
        provider.settings = {
          ...(provider.settings ?? {}),
          baseURL: info.settings.baseURL,
          apiKey: info.settings.apiKey,
        }
      })

      const models = selectPickerModels(catalog.models, settings).map((model) => modelInfo(sdk, model))
      editor.models.set(PROVIDER_ID, models)
    })

    // Sticky routing: every request for a session carries one stable session
    // id header so OmniRoute can keep a session on the same connection.
    if (typeof ctx.session?.hook === "function") {
      try {
        await ctx.session.hook(
          "model.request",
          (request) => {
            ensureOmniRouteSessionHeader(request)
          },
          { providerID: PROVIDER_ID },
        )
      } catch {
        // Hosts without the session hook keep OpenCode's built-in headers.
      }
    }

    // A transform only replays when the registry changes. The panel writes the
    // key, settings, and catalog cache without touching the registry, so watch
    // those files and reload so edits take effect on the next request.
    let reloadTimer = null
    const watchers = []
    const watched = new Set()
    const watchFilters = new Map()

    const scheduleReload = () => {
      if (reloadTimer) clearTimeout(reloadTimer)
      reloadTimer = setTimeout(() => {
        reloadTimer = null
        void (async () => {
          armWatchers()
          catalog = await load()
          await ctx.provider.reload().catch(() => {})
        })()
      }, RELOAD_DEBOUNCE_MS)
      reloadTimer.unref?.()
    }

    const armWatch = (dir, matcher) => {
      if (!dir) return
      let filters = watchFilters.get(dir)
      if (!filters) {
        filters = new Set()
        watchFilters.set(dir, filters)
      }
      filters.add(matcher)
      if (watched.has(dir) || !existsSync(dir)) return
      try {
        const watcher = watch(dir, { persistent: false }, (_event, filename) => {
          const name = filename ? String(filename) : ""
          if (!name) {
            scheduleReload()
            return
          }
          for (const match of watchFilters.get(dir) ?? []) {
            if (match(name)) {
              scheduleReload()
              return
            }
          }
        })
        watcher.on("error", () => {
          try {
            watcher.close()
          } catch {}
          watched.delete(dir)
        })
        watched.add(dir)
        watchers.push(watcher)
      } catch {}
    }

    const armWatchers = () => {
      armWatch(
        dirname(SETTINGS_PATH),
        (name) => name === "omniroute.json" || name.startsWith("omniroute.json.tmp-"),
      )
      armWatch(
        dirname(KEY_PATH),
        (name) => name === basename(KEY_PATH) || name.startsWith(`${basename(KEY_PATH)}.tmp-`),
      )
      armWatch(dirname(CACHE_DIR), (name) => name === basename(CACHE_DIR))
      armWatch(
        CACHE_DIR,
        (name) => name === "catalog.json" || name.startsWith("catalog.json.tmp-"),
      )
    }

    armWatchers()

    return () => {
      if (reloadTimer) clearTimeout(reloadTimer)
      for (const watcher of watchers) {
        try {
          watcher.close()
        } catch {}
      }
    }
  },
}
