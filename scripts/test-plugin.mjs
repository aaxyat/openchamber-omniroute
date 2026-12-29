// Hermetic tests for the OpenCode v2 plugin half. No OpenCode server is
// needed: a stand-in editor records providers/models, and the catalog cache is
// seeded so setup is deterministic.
// Run: node scripts/test-plugin.mjs

import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const home = mkdtempSync(join(tmpdir(), "omniroute-plugin-test-"))
process.env.HOME = home
delete process.env.OMNIROUTE_API_KEY
mkdirSync(join(home, ".config", "opencode"), { recursive: true })

const core = await import("../plugin/core.js")
const paths = core.pathsForHome(home)
assert.equal(core.PATHS.settingsPath, paths.settingsPath)

const catalogModels = [
  {
    id: "cc/claude-opus-4-6",
    name: "Claude Opus 4.6",
    context: 200000,
    output: 64000,
    input: ["text", "image"],
    tools: true,
    reasoning: ["low", "medium", "high", "max"],
    released: "2026-02-05",
  },
  {
    id: "codex/gpt-5.5",
    name: "GPT-5.5",
    context: 400000,
    output: 32768,
    input: ["text"],
    tools: true,
    reasoning: [],
    reasoningCapable: true,
    released: null,
  },
  {
    id: "local/llama",
    name: "Llama",
    context: 128000,
    output: 8192,
    input: ["text"],
    tools: false,
    reasoning: [],
    released: null,
  },
]
core.writeCache({ fetchedAt: Date.now(), models: catalogModels }, paths)

const fetchCalls = []
let failFetch = false
globalThis.fetch = async (url, options = {}) => {
  fetchCalls.push({ url: String(url), headers: options.headers ?? {} })
  if (failFetch) throw new Error("offline")
  throw new Error(`unexpected fetch ${url}`)
}

const providers = new Map()
const modelSets = new Map()
const transformCallbacks = []
let reloadCount = 0
const removals = []
const editor = {
  update(id, fn) {
    const provider = providers.get(id) ?? { id }
    fn(provider)
    providers.set(id, provider)
  },
  models: {
    set(id, models) {
      modelSets.set(id, models)
    },
  },
  remove(id) {
    removals.push(id)
    providers.delete(id)
    modelSets.delete(id)
  },
}
const ctx = {
  provider: {
    transform(callback) {
      transformCallbacks.push(callback)
      callback(editor)
    },
    async reload() {
      reloadCount += 1
      for (const callback of transformCallbacks) callback(editor)
    },
  },
  session: {
    hooks: [],
    async hook(name, callback, options) {
      this.hooks.push({ name, callback, options })
    },
  },
}

const pluginModule = await import("../plugin/index.js")
const plugin = pluginModule.default
const ensureOmniRouteSessionHeader = pluginModule.ensureOmniRouteSessionHeader
assert.equal(plugin.id, "omniroute")
const cleanup = await plugin.setup(ctx)
// Let fs.watch start delivering directory events before the first write.
await new Promise((resolve) => setTimeout(resolve, 120))

const results = []
const check = async (name, fn) => {
  await fn()
  results.push(`  ok    ${name}`)
}

async function waitFor(predicate, timeoutMs = 4000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  return predicate()
}

function modelsWithKey() {
  return modelSets.get("omniroute") ?? []
}

try {
  await check("registers the omniroute provider on the OpenAI-compatible runtime", async () => {
    assert.deepEqual([...providers.keys()], ["omniroute"])
    const provider = providers.get("omniroute")
    assert.equal(provider.name, "OmniRoute")
    assert.equal(provider.package, "@opencode/ai/providers/openai-compatible")
    assert.equal(provider.activation, "enabled")
    assert.equal(provider.canonical, undefined)
    assert.equal(provider.settings.baseURL, "http://localhost:20128/v1")
    assert.equal(provider.settings.apiKey, "")
    assert.equal(JSON.stringify(provider).includes("{file:"), false)
    assert.equal(fetchCalls.length, 0, "a fresh cache must not hit the network")
    assert.deepEqual(modelsWithKey().map((m) => m.id), [
      "cc/claude-opus-4-6",
      "codex/gpt-5.5",
      "local/llama",
    ])
  })

  await check("model metadata maps limits, capabilities, variants, and release date", async () => {
    const models = modelsWithKey()
    const claude = models.find((m) => m.id === "cc/claude-opus-4-6")
    assert.equal(claude.providerID, "omniroute")
    assert.equal(claude.modelID, "cc/claude-opus-4-6")
    assert.equal(claude.name, "Claude Opus 4.6")
    assert.deepEqual(claude.capabilities, { tools: true, input: ["text", "image"], output: ["text"] })
    assert.deepEqual(claude.limit, { context: 200000, output: 64000 })
    assert.deepEqual(claude.cost, [])
    assert.deepEqual(claude.variants, [
      { id: "low", settings: { reasoningEffort: "low" } },
      { id: "medium", settings: { reasoningEffort: "medium" } },
      { id: "high", settings: { reasoningEffort: "high" } },
      { id: "max", settings: { reasoningEffort: "max" } },
    ])
    assert.equal(claude.time.released, Date.parse("2026-02-05"))
    assert.equal(claude.status, "active")
    assert.equal(claude.enabled, true)

    const codex = models.find((m) => m.id === "codex/gpt-5.5")
    assert.deepEqual(codex.capabilities.input, ["text"])
    assert.deepEqual(codex.limit, { context: 400000, output: 32768 })
    assert.deepEqual(
      codex.variants,
      ["none", "low", "medium", "high", "xhigh"].map((level) => ({
        id: level,
        settings: { reasoningEffort: level },
      })),
      "a reasoning-capable model with no stored tiers gets family-heuristic variants",
    )
    assert.equal(codex.time.released, 0)

    const llama = models.find((m) => m.id === "local/llama")
    assert.equal(llama.capabilities.tools, false)
  })

  await check("registers a model.request hook that guarantees a consistent x-session-id header", async () => {
    const entry = ctx.session.hooks.find((hook) => hook.name === "model.request")
    assert.ok(entry, "model.request hook must be registered")
    assert.deepEqual(entry.options, { providerID: "omniroute" })

    const builtIn = {
      sessionID: "ses_abc",
      model: { providerID: "omniroute" },
      headers: { "X-Session-Id": "ses_parent", "x-session-affinity": "ses_parent" },
    }
    entry.callback(builtIn)
    assert.equal(builtIn.headers["X-Session-Id"], "ses_parent")
    assert.equal("x-session-id" in builtIn.headers, false)

    const affinityOnly = {
      sessionID: "ses_child",
      model: { providerID: "omniroute" },
      headers: { "x-session-affinity": "ses_parent" },
    }
    entry.callback(affinityOnly)
    assert.equal(affinityOnly.headers["x-session-id"], "ses_parent")

    const opencodeId = {
      sessionID: "ses_child",
      model: { providerID: "omniroute" },
      headers: { "x-opencode-session-id": "ses_child" },
    }
    ensureOmniRouteSessionHeader(opencodeId)
    assert.equal(opencodeId.headers["x-session-id"], "ses_child")

    const bare = { sessionID: "ses_abc", model: { providerID: "omniroute" } }
    ensureOmniRouteSessionHeader(bare)
    assert.equal(bare.headers["x-session-id"], "ses_abc")
    const again = { sessionID: "ses_abc", model: { providerID: "omniroute" }, headers: { ...bare.headers } }
    ensureOmniRouteSessionHeader(again)
    assert.equal(again.headers["x-session-id"], "ses_abc")

    const other = { sessionID: "ses_abc", model: { providerID: "vibe" }, headers: {} }
    ensureOmniRouteSessionHeader(other)
    assert.deepEqual(other.headers, {})

    const dirty = { sessionID: "bad\nid\u0000", model: { providerID: "omniroute" }, headers: {} }
    ensureOmniRouteSessionHeader(dirty)
    assert.equal(dirty.headers["x-session-id"], "badid")

    const empty = { sessionID: "\n", model: { providerID: "omniroute" }, headers: {} }
    ensureOmniRouteSessionHeader(empty)
    assert.equal("x-session-id" in empty.headers, false)
  })

  await check("writing the key file triggers a reload and the transform reads the new key", async () => {
    const before = reloadCount
    const key = "sk-omniroute-plugin-test-key"
    core.writeKey(key, paths)
    assert.equal(statSync(paths.keyPath).mode & 0o777, 0o600)
    assert.equal(
      await waitFor(() => reloadCount > before && providers.get("omniroute")?.settings.apiKey === key),
      true,
    )
    assert.equal(modelsWithKey().length, 3)
    assert.equal(readFileSync(paths.keyPath, "utf8"), key)
  })

  await check("changing the base URL triggers a reload and the provider points at the new gateway", async () => {
    const before = reloadCount
    core.writeSettings({ version: 1, baseURL: "https://gw.example.com", hiddenModels: [] }, paths)
    assert.equal(
      await waitFor(
        () =>
          reloadCount > before &&
          providers.get("omniroute")?.settings.baseURL === "https://gw.example.com/v1",
      ),
      true,
    )
  })

  await check("hidden models are excluded from the registered inventory until shown again", async () => {
    core.writeSettings(
      { version: 1, baseURL: "https://gw.example.com", hiddenModels: ["codex/gpt-5.5"] },
      paths,
    )
    assert.equal(await waitFor(() => modelsWithKey().length === 2), true)
    assert.deepEqual(modelsWithKey().map((m) => m.id), ["cc/claude-opus-4-6", "local/llama"])
    core.writeSettings({ version: 1, baseURL: "https://gw.example.com", hiddenModels: [] }, paths)
    assert.equal(await waitFor(() => modelsWithKey().length === 3), true)
  })

  await check("removing the key triggers a reload and clears the provider key", async () => {
    const before = reloadCount
    core.deleteKey(paths)
    assert.equal(
      await waitFor(() => reloadCount > before && providers.get("omniroute")?.settings.apiKey === ""),
      true,
    )
  })

  await check("a catalog cache update triggers a reload with the new models", async () => {
    const before = reloadCount
    core.writeCache(
      {
        fetchedAt: Date.now(),
        models: [{ id: "new/model", name: "New Model", context: 64000, output: 4096, input: ["text"] }],
      },
      paths,
    )
    assert.equal(
      await waitFor(
        () =>
          reloadCount > before &&
          modelsWithKey().length === 1 &&
          modelsWithKey()[0].id === "new/model",
      ),
      true,
    )
  })

  await check("without a cache and with the network down, no models are registered", async () => {
    rmSync(paths.cachePath, { force: true })
    failFetch = true
    try {
      core.writeSettings({ version: 1, baseURL: "https://gw.example.com", hiddenModels: [] }, paths)
      assert.equal(await waitFor(() => modelsWithKey().length === 0), true)
      assert.equal(fetchCalls.length, 0, "without a key the plugin does not probe /v1/models")
      // With a key the plugin tries to refresh from the gateway and stays empty offline.
      core.writeKey("sk-omniroute-offline-test", paths)
      assert.equal(await waitFor(() => fetchCalls.length >= 1), true)
      assert.equal(fetchCalls.at(-1).url, "https://gw.example.com/v1/models")
      assert.equal(modelsWithKey().length, 0)
    } finally {
      failFetch = false
    }
  })
} finally {
  cleanup()
}

for (const line of results) console.log(line)
console.log(`\n${results.length} plugin checks passed`)
