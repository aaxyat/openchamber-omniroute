// Panel controller and package-shape tests. The controller is exercised
// against an in-memory stand-in for the service; the built panel asset is
// checked for freshness and validity against the OpenChamber manifest schema.
// Run: node scripts/test-panel.mjs

import assert from "node:assert/strict"
import { existsSync, readFileSync, statSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { parseManifestJson } from "@openchamber/sdk/schemas"

import { createPanelController } from "../panel/src/controller.js"

const projectDir = fileURLToPath(new URL("..", import.meta.url))

const results = []
const check = async (name, fn) => {
  await fn()
  results.push(`  ok    ${name}`)
}

const clone = (value) => JSON.parse(JSON.stringify(value))

const usage = {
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
    },
  },
  providers: [
    {
      connectionId: "conn-claude",
      provider: "claude",
      plan: "max",
      quotas: {
        "session (5h)": { used: 60, total: 100, remaining: 40, remainingPercentage: 40, resetAt: "2026-12-29T18:00:00.000Z" },
      },
    },
  ],
}

const modelClaude = {
  id: "cc/claude-opus-4-6",
  name: "Claude Opus 4.6",
  context: 200000,
  output: 64000,
  input: ["text", "image"],
  tools: true,
  reasoning: ["low", "medium", "high", "max"],
  released: "2026-02-05",
  vision: true,
  hidden: false,
  registered: true,
}
const modelCodex = {
  id: "codex/gpt-5.5",
  name: "GPT-5.5",
  context: 400000,
  output: 32768,
  input: ["text"],
  tools: true,
  reasoning: [],
  released: null,
  vision: false,
  hidden: true,
  registered: false,
}
const modelOther = {
  id: "local/llama",
  name: "Llama",
  context: 128000,
  output: 8192,
  input: ["text"],
  tools: false,
  reasoning: [],
  released: null,
  vision: false,
  hidden: false,
  registered: true,
}

function baseBacking(overrides = {}) {
  return {
    providerID: "omniroute",
    providerName: "OmniRoute",
    baseURL: "http://localhost:20128/v1",
    configured: true,
    key: { present: true, mask: "sk-omn…cdef (45 chars)", path: "/tmp/omniroute-key" },
    usage,
    usageError: null,
    usageStatus: "ok",
    models: [modelClaude, modelCodex, modelOther],
    catalog: {
      fetchedAt: Date.now(),
      stale: false,
      error: null,
      count: 3,
      hiddenCount: 1,
      registeredCount: 2,
    },
    paths: { settings: "/tmp/omniroute.json", key: "/tmp/omniroute-key", cache: "/tmp/catalog.json" },
    ...overrides,
  }
}

let backing = baseBacking()
let calls = []
let failState = false
let verifyFail = false
let refreshFail = false
let testFail = false
let keyReject = false

function recompute() {
  let registered = 0
  for (const model of backing.models) {
    model.registered = !model.hidden
    if (model.registered) registered += 1
  }
  backing.catalog.count = backing.models.length
  backing.catalog.hiddenCount = backing.models.filter((model) => model.hidden).length
  backing.catalog.registeredCount = registered
}

async function fakeCall(path, options = {}) {
  const method = options.method ?? "GET"
  const body = options.body ? JSON.parse(options.body) : undefined
  calls.push({ path, method, body })
  if (failState && path === "/state") throw new Error("service unavailable")
  if (path === "/state" && method === "GET") return clone(backing)
  if (path === "/key" && method === "POST") {
    if (keyReject) throw new Error("OmniRoute rejected the key (HTTP 401 auth): invalid api key")
    backing.configured = true
    backing.baseURL = body.baseURL ? `${body.baseURL.replace(/\/+$/, "")}/v1` : backing.baseURL
    backing.key = { present: true, mask: "sk-omn…cdef (45 chars)", path: "/tmp/omniroute-key" }
    backing.usage = usage
    backing.usageError = null
    backing.usageStatus = "ok"
    return { ok: true, state: clone(backing) }
  }
  if (path === "/config" && method === "PUT") {
    backing.baseURL = `${body.baseURL.replace(/\/+$/, "")}/v1`
    return { ok: true, state: clone(backing) }
  }
  if (path === "/key" && method === "DELETE") {
    backing.configured = false
    backing.key = { present: false, mask: null, path: "/tmp/omniroute-key" }
    backing.usage = null
    backing.usageError = null
    backing.usageStatus = "none"
    return { ok: true, state: clone(backing) }
  }
  if (path === "/verify" && method === "POST") {
    if (verifyFail) {
      backing.usage = null
      backing.usageError = "catalog unavailable"
      backing.usageStatus = "error"
      return {
        ok: false,
        error: "catalog unavailable",
        status: 503,
        errorType: null,
        requestId: null,
        state: clone(backing),
      }
    }
    backing.usage = usage
    backing.usageStatus = "ok"
    return { ok: true, state: clone(backing) }
  }
  if (path === "/catalog/refresh" && method === "POST") {
    if (refreshFail) throw new Error("Catalog refresh failed: catalog unavailable")
    if (!backing.models.some((model) => model.id === "fresh/model")) {
      backing.models.push({ ...modelOther, id: "fresh/model", name: "Fresh Model" })
    }
    recompute()
    backing.catalog.stale = false
    return { ok: true, state: clone(backing) }
  }
  if (path === "/models/hidden" && method === "PUT") {
    const model = backing.models.find((item) => item.id === body.modelId)
    model.hidden = body.hidden
    recompute()
    return { ok: true, hidden: body.hidden, state: clone(backing) }
  }
  if (path === "/test" && method === "POST") {
    const model = body?.model ?? "cc/claude-opus-4-6"
    if (testFail) {
      return {
        ok: false,
        model,
        error: "Rate limit exceeded",
        errorType: "rate_limit",
        status: 429,
        requestId: "req-chat-fail",
        latencyMs: 21,
      }
    }
    return {
      ok: true,
      model,
      text: "OMNIROUTE OK",
      promptTokens: 12,
      completionTokens: 3,
      totalTokens: 15,
      costUsd: null,
      provider: "claude",
      upstreamModel: model,
      requestId: "req-chat-ok",
      latencyMs: 123,
    }
  }
  throw new Error(`unexpected fake call ${method} ${path}`)
}

const snapshots = []
const controller = createPanelController({
  call: fakeCall,
  onChange: (state) => snapshots.push(state),
})

try {
  await check("refresh loads state and clears loading", async () => {
    await controller.refresh()
    assert.equal(controller.snapshot().loading, false)
    assert.equal(controller.snapshot().data.models.length, 3)
    assert.equal(controller.snapshot().data.baseURL, "http://localhost:20128/v1")
    assert.equal(controller.snapshot().data.key.present, true)
    assert.equal(controller.snapshot().data.usageStatus, "ok")
  })

  await check("visibleModels applies hidden and text filters", async () => {
    assert.deepEqual(controller.visibleModels().map((m) => m.id), ["cc/claude-opus-4-6", "local/llama"])
    controller.setFilter("claude")
    assert.deepEqual(controller.visibleModels().map((m) => m.id), ["cc/claude-opus-4-6"])
    controller.setFilter("gpt")
    assert.deepEqual(controller.visibleModels().map((m) => m.id), [])
    controller.setFilter("")
    controller.setShowHidden(true)
    assert.deepEqual(
      controller.visibleModels().map((m) => m.id),
      ["cc/claude-opus-4-6", "codex/gpt-5.5", "local/llama"],
    )
    controller.setShowHidden(false)
  })

  await check("saveConnection validates client-side, posts base URL + key, and reports rejection", async () => {
    backing.key = { present: false, mask: null, path: "/tmp/omniroute-key" }
    await controller.refresh()
    calls = []
    assert.equal(await controller.saveConnection("http://localhost:20128", "   "), false)
    assert.equal(calls.length, 0)
    assert.match(controller.snapshot().error, /Paste an OmniRoute API key/)
    controller.clearMessages()

    keyReject = true
    assert.equal(await controller.saveConnection("http://localhost:20128", "sk-bad"), false)
    keyReject = false
    assert.equal(calls[0].method, "POST")
    assert.equal(calls[0].path, "/key")
    assert.deepEqual(calls[0].body, { key: "sk-bad", baseURL: "http://localhost:20128" })
    assert.match(controller.snapshot().error, /rejected the key/)

    controller.setConnectionFormOpen(true)
    assert.equal(controller.snapshot().connectionFormOpen, true)
    assert.equal(await controller.saveConnection("http://localhost:20128", "sk-good"), true)
    assert.deepEqual(calls[1].body, { key: "sk-good", baseURL: "http://localhost:20128" })
    assert.equal(controller.snapshot().busy, null)
    assert.equal(controller.snapshot().connectionFormOpen, false)
    assert.match(controller.snapshot().notice, /Connected to OmniRoute · 3 models/)
    assert.equal(controller.snapshot().data.key.present, true)
  })

  await check("saveConnection with a blank key updates only the base URL via PUT /config", async () => {
    calls = []
    controller.clearMessages()
    assert.equal(await controller.saveConnection("https://gw.example.com", ""), true)
    assert.equal(calls[0].method, "PUT")
    assert.equal(calls[0].path, "/config")
    assert.deepEqual(calls[0].body, { baseURL: "https://gw.example.com" })
    assert.equal(controller.snapshot().data.baseURL, "https://gw.example.com/v1")
    assert.match(controller.snapshot().notice, /Base URL updated/)
  })

  await check("verifyKey reports success and surfaces failures", async () => {
    calls = []
    assert.equal(await controller.verifyKey(), true)
    assert.equal(calls[0].path, "/verify")
    assert.equal(calls[0].method, "POST")
    assert.match(controller.snapshot().notice, /Connection verified · 3 models/)

    verifyFail = true
    assert.equal(await controller.verifyKey(), false)
    verifyFail = false
    assert.equal(controller.snapshot().busy, null)
    assert.match(controller.snapshot().error, /Connection check failed \(HTTP 503\): catalog unavailable/)
  })

  await check("toggleHidden sends the patch and updates state", async () => {
    calls = []
    controller.clearMessages()
    assert.equal(await controller.toggleHidden("codex/gpt-5.5", false), true)
    assert.equal(calls[0].method, "PUT")
    assert.equal(calls[0].path, "/models/hidden")
    assert.deepEqual(calls[0].body, { modelId: "codex/gpt-5.5", hidden: false })
    assert.equal(controller.snapshot().data.catalog.hiddenCount, 0)
    assert.match(controller.snapshot().notice, /Shown codex\/gpt-5\.5/)
    assert.equal(await controller.toggleHidden("local/llama", true), true)
    assert.equal(controller.snapshot().data.models.find((m) => m.id === "local/llama").hidden, true)
    await controller.toggleHidden("local/llama", false)
  })

  await check("refreshCatalog updates the inventory and surfaces failures", async () => {
    calls = []
    assert.equal(await controller.refreshCatalog(), true)
    assert.equal(calls[0].path, "/catalog/refresh")
    assert.equal(controller.snapshot().data.catalog.count, 4)
    assert.match(controller.snapshot().notice, /Catalog refreshed · 4 models/)

    refreshFail = true
    assert.equal(await controller.refreshCatalog(), false)
    refreshFail = false
    assert.match(controller.snapshot().error, /Catalog refresh failed/)
  })

  await check("runTest stores the test result and clears busy", async () => {
    calls = []
    controller.clearMessages()
    const ok = await controller.runTest("codex/gpt-5.5")
    assert.equal(ok.ok, true)
    assert.equal(calls[0].path, "/test")
    assert.deepEqual(calls[0].body, { model: "codex/gpt-5.5" })
    assert.equal(controller.snapshot().busy, null)
    assert.equal(controller.snapshot().testResult.text, "OMNIROUTE OK")
    assert.equal(controller.snapshot().testResult.totalTokens, 15)

    testFail = true
    const failed = await controller.runTest()
    testFail = false
    assert.equal(failed.ok, false)
    assert.equal(controller.snapshot().testResult.errorType, "rate_limit")
    assert.equal(controller.snapshot().testResult.requestId, "req-chat-fail")
    assert.deepEqual(calls[1].body, {})
    assert.equal(controller.snapshot().error, null, "a failed test call belongs in the test card, not the global banner")
  })

  await check("clearKey resets key, usage, and the test result", async () => {
    calls = []
    assert.equal(await controller.clearKey(), true)
    assert.equal(calls[0].method, "DELETE")
    assert.equal(calls[0].path, "/key")
    assert.equal(controller.snapshot().data.key.present, false)
    assert.equal(controller.snapshot().data.usage, null)
    assert.equal(controller.snapshot().testResult, null)
    assert.match(controller.snapshot().notice, /API key removed/)
  })

  await check("refresh errors are surfaced and recover on the next refresh", async () => {
    failState = true
    await controller.refresh()
    assert.match(controller.snapshot().error, /service unavailable/)
    failState = false
    await controller.refresh()
    assert.equal(controller.snapshot().error, null)
    assert.equal(controller.snapshot().data.providerID, "omniroute")
  })

  await check("package manifest parses and the built panel, service, plugin, and logo are present", async () => {
    const manifestText = readFileSync(resolve(projectDir, "package.json"), "utf8")
    const parsed = parseManifestJson(manifestText)
    assert.equal(parsed.ok, true, parsed.ok ? "" : parsed.message)
    const manifest = parsed.manifest
    const pkg = JSON.parse(manifestText)
    assert.equal(pkg.openchamber.id, "omniroute")
    assert.equal(pkg.openchamber.name, "OmniRoute")
    assert.equal(manifest.contributes.panel.id, "omniroute")
    assert.equal(manifest.contributes.opencodePlugin, "plugin")
    assert.equal(manifest.contributes.service.entry, "service/main.js")
    assert.equal(manifest.contributes.service.runtime, "host")
    assert.deepEqual(manifest.contributes.service.provides, ["quota"])
    assert.equal(manifest.contributes.panel.entry, "panel/index.html")
    assert.ok(manifest.contributes.providerLogos.omniroute)
    assert.ok(manifest.contributes.filesystem.includes("~/.config/opencode/omniroute-key"))
    assert.ok(manifest.contributes.filesystem.includes("~/.config/opencode/omniroute.json"))
    assert.ok(manifest.contributes.filesystem.includes("~/.cache/omniroute/**"))

    assert.equal(pkg.name, "openchamber-omniroute")
    assert.equal(pkg.version, "1.0.0")
    assert.equal(pkg.scripts.build, "bun scripts/build-panel.mjs")

    assert.match(
      readFileSync(resolve(projectDir, "panel/index.html"), "utf8"),
      /<script src="main\.js"><\/script>/,
    )
    const builtPath = resolve(projectDir, "panel/main.js")
    const built = readFileSync(builtPath, "utf8")
    assert.ok(statSync(builtPath).size > 1000)
    assert.ok(built.includes("OmniRoute"))
    assert.ok(!built.includes("import "), "panel/main.js must be a classic IIFE without ESM imports")
    assert.ok(statSync(builtPath).mtimeMs >= statSync(resolve(projectDir, "panel/src/main.js")).mtimeMs)
    assert.ok(statSync(builtPath).mtimeMs >= statSync(resolve(projectDir, "panel/src/controller.js")).mtimeMs)

    for (const file of ["logos/omniroute.svg", "plugin/index.js", "plugin/core.js", "plugin/quota.js", "service/main.js"]) {
      assert.equal(existsSync(resolve(projectDir, file)), true, `${file} should exist`)
    }
    const logo = readFileSync(resolve(projectDir, "logos/omniroute.svg"), "utf8")
    assert.match(logo, /viewBox="0 0 24 24"/)
    assert.match(logo, /currentColor/, "rail icon is painted as a currentColor mask")
    assert.doesNotMatch(logo, /<rect/, "rail icon must have a transparent background")
  })
} finally {
  // no resources to close
}

for (const line of results) console.log(line)
console.log(`\n${results.length} panel checks passed`)
