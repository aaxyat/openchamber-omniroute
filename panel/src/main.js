import { connectHost } from "@openchamber/sdk"
import { applyHostReady } from "@openchamber/sdk/ui"

import { formatUsd } from "../../plugin/quota.js"
import { createPanelController } from "./controller.js"

const host = connectHost()
const root = document.querySelector("#root")
if (!root) throw new Error("missing #root")

const el = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

const style = document.createElement("style")
style.textContent = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px 18px 28px;
    background: var(--oc-bg, #fff);
    color: var(--oc-fg, #111);
    font: 13px/1.5 var(--oc-font, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif);
  }
  h1 { margin: 0; font-size: 16px; font-weight: 650; letter-spacing: -0.01em; }
  h2 { margin: 0; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.07em; color: var(--oc-muted, #666); }
  h3 { margin: 0; font-size: 12px; font-weight: 600; }
  .muted { color: var(--oc-muted, #666); }
  .small { font-size: 11.5px; }
  .mono { font-family: var(--oc-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 11.5px; }
  .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .spread { justify-content: space-between; }
  .stack { display: flex; flex-direction: column; gap: 8px; }
  .hero { display: flex; align-items: center; gap: 10px; margin-bottom: 4px; }
  .logo { width: 28px; height: 28px; border-radius: 7px; flex: none; display: inline-flex; }
  .logo svg { width: 100%; height: 100%; display: block; }
  .lede { margin: 0 0 14px; color: var(--oc-muted, #666); max-width: 66ch; }
  .btn {
    appearance: none; border: 1px solid var(--oc-border, #d8d8d8); background: var(--oc-elevated, #fafafa);
    color: inherit; font: inherit; font-weight: 500; padding: 5px 10px; border-radius: var(--oc-radius, 7px);
    cursor: pointer; white-space: nowrap;
  }
  .btn:hover:not(:disabled) { background: var(--oc-hover, #f0f0f0); }
  .btn:disabled { opacity: 0.55; cursor: default; }
  .btn.primary { background: var(--oc-primary, #315CDA); border-color: transparent; color: var(--oc-primary-fg, #fff); }
  .btn.primary:hover:not(:disabled) { background: var(--oc-primary, #315CDA); filter: brightness(1.06); }
  .btn.danger { color: var(--oc-error-text, #b42318); }
  .btn.subtle { background: transparent; }
  .btn.small-btn { padding: 3px 8px; font-size: 11.5px; }
  input[type="password"], input[type="text"], select {
    flex: 1 1 180px; min-width: 0; font: inherit; padding: 5px 8px; border-radius: var(--oc-radius, 7px);
    border: 1px solid var(--oc-border, #d8d8d8); background: var(--oc-elevated, #fff); color: inherit;
  }
  input[type="checkbox"] { accent-color: var(--oc-primary, #315CDA); }
  input:focus-visible, select:focus-visible, .btn:focus-visible { outline: 2px solid var(--oc-focus, #315CDA); outline-offset: 1px; }
  .field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 8px; }
  .field label { font-size: 11px; font-weight: 600; color: var(--oc-muted, #666); }
  .field input[type="text"], .field input[type="password"] { flex: none; width: 100%; }
  .card { border: 1px solid var(--oc-border, #e6e6e6); border-radius: var(--oc-radius, 10px); padding: 12px; background: var(--oc-surface, transparent); }
  .card + .card { margin-top: 10px; }
  .card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
  .badge {
    display: inline-flex; align-items: center; border-radius: 999px; padding: 1px 7px; font-size: 10.5px;
    font-weight: 600; letter-spacing: 0.01em; background: var(--oc-elevated, #f4f4f4); color: var(--oc-muted, #555);
    white-space: nowrap;
  }
  .badge.good { background: color-mix(in srgb, var(--oc-success, #157f3d) 14%, transparent); color: var(--oc-success-text, #157f3d); }
  .badge.warn { background: color-mix(in srgb, var(--oc-warning, #b54708) 14%, transparent); color: var(--oc-warning-text, #b54708); }
  .badge.bad { background: color-mix(in srgb, var(--oc-error, #b42318) 12%, transparent); color: var(--oc-error-text, #b42318); }
  .badge.vision { background: color-mix(in srgb, var(--oc-primary, #315CDA) 13%, transparent); }
  .banner { padding: 9px 11px; border-radius: var(--oc-radius, 7px); border: 1px solid; margin-bottom: 10px; }
  .banner.error { border-color: var(--oc-error, #b42318); color: var(--oc-error-text, #b42318); }
  .banner.notice { border-color: var(--oc-success, #157f3d); color: var(--oc-success-text, #157f3d); }
  .banner.warn { border-color: var(--oc-warning, #b54708); color: var(--oc-warning-text, #b54708); }
  .stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .stat { border: 1px solid var(--oc-border, #e6e6e6); border-radius: var(--oc-radius, 8px); padding: 8px 10px; min-width: 0; }
  .stat .k { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--oc-muted, #666); }
  .stat .v { font-size: 18px; font-weight: 650; font-variant-numeric: tabular-nums; margin-top: 1px; overflow-wrap: anywhere; }
  .stat .s { font-size: 11px; color: var(--oc-muted, #666); margin-top: 1px; }
  .keyline { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .keymask { padding: 4px 8px; border-radius: var(--oc-radius, 6px); background: var(--oc-elevated, #f4f4f4); }
  .quota-group { border: 1px solid var(--oc-border, #e6e6e6); border-radius: var(--oc-radius, 8px); padding: 8px 10px; }
  .quota-group + .quota-group { margin-top: 8px; }
  .quota-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
  .quota-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 3px 0; font-size: 12px; }
  .quota-row + .quota-row { border-top: 1px dashed var(--oc-border, #e6e6e6); }
  .quota-name { min-width: 0; overflow-wrap: anywhere; }
  .quota-value { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .model-tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
  .model-tools input[type="text"] { flex: 1 1 160px; }
  .check { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; white-space: nowrap; }
  .model-list { max-height: 340px; overflow: auto; border: 1px solid var(--oc-border, #e6e6e6); border-radius: var(--oc-radius, 8px); }
  .model { padding: 8px 10px; border-bottom: 1px solid var(--oc-border, #e6e6e6); display: flex; gap: 10px; align-items: flex-start; justify-content: space-between; }
  .model:last-child { border-bottom: 0; }
  .model.is-hidden { opacity: 0.62; }
  .model-main { min-width: 0; flex: 1; }
  .model-name { font-weight: 600; }
  .model-id { color: var(--oc-muted, #666); font-family: var(--oc-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 11px; overflow-wrap: anywhere; }
  .model-meta { margin-top: 3px; display: flex; gap: 5px; flex-wrap: wrap; }
  .result { margin-top: 10px; padding: 9px 11px; border-radius: var(--oc-radius, 8px); border: 1px solid var(--oc-border, #e6e6e6); background: var(--oc-elevated, #fafafa); }
  .result.good { border-color: color-mix(in srgb, var(--oc-success, #157f3d) 45%, var(--oc-border, #e6e6e6)); }
  .result.bad { border-color: color-mix(in srgb, var(--oc-error, #b42318) 50%, var(--oc-border, #e6e6e6)); }
  .result-title { font-weight: 600; margin-bottom: 4px; }
  .kv { display: grid; grid-template-columns: 88px minmax(0, 1fr); gap: 3px 10px; font-size: 12px; }
  .kv dt { color: var(--oc-muted, #666); }
  .kv dd { margin: 0; overflow-wrap: anywhere; }
  .footer { margin-top: 12px; color: var(--oc-muted, #666); font-size: 11px; line-height: 1.6; overflow-wrap: anywhere; }
  code { background: var(--oc-elevated, #f4f4f4); border-radius: 4px; padding: 1px 5px; font: 11px/1.4 var(--oc-mono, ui-monospace, SFMono-Regular, Menlo, monospace); overflow-wrap: anywhere; }
  a { color: var(--oc-primary, #315CDA); }
  .hidden { display: none !important; }
`
document.head.append(style)

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#0F766E"/><g transform="translate(4 4)" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h5l2-5 2 10 2-5h5"/><circle cx="4" cy="12" r="1.7" fill="white"/><circle cx="20" cy="12" r="1.7" fill="white"/></g></svg>`

let controller = null
const ui = {
  draftKey: "",
  draftBaseURL: "",
  baseURLTouched: false,
  testModel: "",
  testModelTouched: false,
}

function fmtTokens(value) {
  if (!Number.isFinite(value)) return "—"
  if (value >= 1_000_000) {
    const m = value / 1_000_000
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`
  }
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`
  return String(value)
}

function fmtTime(ms) {
  if (!ms) return "never"
  try {
    const diff = Date.now() - ms
    if (diff < 60_000) return "just now"
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
    return new Date(ms).toLocaleDateString()
  } catch {
    return "unknown"
  }
}

function fmtReset(value) {
  if (!value) return null
  const ms = typeof value === "number" ? (value < 1e12 ? value * 1000 : value) : Date.parse(value)
  if (!Number.isFinite(ms)) return null
  const diff = ms - Date.now()
  if (diff <= 0) return "resets now"
  const minutes = Math.ceil(diff / 60_000)
  if (minutes < 60) return `resets in ${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `resets in ${hours}h ${minutes % 60}m`
  return `resets ${new Date(ms).toLocaleDateString()}`
}

function titleCase(value) {
  const text = String(value ?? "").trim()
  if (!text) return "Provider"
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function button(label, className, onClick, disabled = false) {
  const node = el("button", className, label)
  node.type = "button"
  node.disabled = disabled
  node.addEventListener("click", onClick)
  return node
}

function badge(label, tone = "") {
  return el("span", `badge${tone ? ` ${tone}` : ""}`, label)
}

function banner(className, text) {
  return el("div", `banner ${className}`, text)
}

function renderConnectionCard(state) {
  const data = state.data
  const card = el("section", "card")
  const head = el("div", "card-head")
  head.append(el("h2", null, "Connection"))
  const present = Boolean(data.key?.present)
  if (!present) head.append(badge("Not connected"))
  else if (data.usageStatus === "ok") head.append(badge("Connected · usage enabled", "good"))
  else if (data.usageStatus === "disabled") head.append(badge("Connected · usage disabled", "warn"))
  else if (data.usageStatus === "error") head.append(badge("Connected · usage error", "bad"))
  else head.append(badge("Connected", "good"))
  card.append(head)

  const busy = state.busy === "key"
  if (!present || state.connectionFormOpen) {
    if (!ui.baseURLTouched) ui.draftBaseURL = data.baseURL ?? "http://localhost:20128/v1"

    const baseField = el("div", "field")
    const baseLabel = el("label", null, "Base URL")
    baseLabel.htmlFor = "base-url-input"
    const baseInput = document.createElement("input")
    baseInput.type = "text"
    baseInput.id = "base-url-input"
    baseInput.autocomplete = "off"
    baseInput.spellcheck = false
    baseInput.placeholder = "http://localhost:20128/v1"
    baseInput.value = ui.draftBaseURL
    baseInput.addEventListener("input", () => {
      ui.draftBaseURL = baseInput.value
      ui.baseURLTouched = true
    })
    baseField.append(baseLabel, baseInput)
    card.append(baseField)

    const keyField = el("div", "field")
    const keyLabel = el("label", null, present ? "New API key (leave blank to keep the saved key)" : "API key")
    keyLabel.htmlFor = "key-input"
    const input = document.createElement("input")
    input.type = "password"
    input.id = "key-input"
    input.autocomplete = "off"
    input.spellcheck = false
    input.placeholder = present ? "Leave blank to keep saved key" : "OmniRoute API key"
    input.value = ui.draftKey
    input.addEventListener("input", () => {
      ui.draftKey = input.value
    })
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault()
        void submit()
      }
    })
    keyField.append(keyLabel, input)
    card.append(keyField)

    const row = el("div", "row")
    const submit = async () => {
      const ok = await controller.saveConnection(ui.draftBaseURL, ui.draftKey)
      if (ok) {
        ui.draftKey = ""
        ui.baseURLTouched = false
      }
    }
    row.append(
      button(busy ? "Connecting…" : present ? "Save changes" : "Save & connect", "btn primary", () => void submit(), busy),
    )
    if (present) {
      row.append(
        button(
          "Cancel",
          "btn subtle",
          () => {
            ui.draftKey = ""
            ui.baseURLTouched = false
            controller.setConnectionFormOpen(false)
          },
          busy,
        ),
      )
    }
    card.append(row)

    const hint = el("p", "muted small")
    hint.style.margin = "8px 0 0"
    hint.append(
      "Enter your OmniRoute gateway URL and an API key from OmniRoute's API-key manager. The key is checked against ",
      el("code", null, "GET /v1/models"),
      " before saving and stored only at ",
      el("code", null, data.key?.path ?? "~/.config/opencode/omniroute-key"),
      " (mode 600).",
    )
    card.append(hint)
    return card
  }

  const line = el("div", "keyline")
  line.append(el("code", "keymask", data.baseURL ?? ""), el("code", "keymask", data.key.mask ?? "stored"))
  line.append(
    button(state.busy === "verify" ? "Verifying…" : "Verify", "btn", () => void controller.verifyKey(), state.busy === "verify"),
    button("Edit connection", "btn", () => controller.setConnectionFormOpen(true), state.busy === "verify"),
    button("Remove key", "btn danger", () => void controller.clearKey(), state.busy === "verify"),
  )
  card.append(line)
  return card
}

function renderUsageCard(state) {
  const data = state.data
  const card = el("section", "card")
  const head = el("div", "card-head")
  head.append(el("h2", null, "Usage"))
  head.append(el("span", "muted small", "GET /api/usage/om-usage?format=json"))
  card.append(head)

  if (data.usageStatus === "disabled") {
    card.append(
      banner(
        "warn",
        `Usage is not enabled for this key: ${data.usageError ?? "Usage command is disabled for this API key."}`,
      ),
    )
    const hint = el(
      "p",
      "muted small",
      "Enable allowUsageCommand for this API key in OmniRoute's API-key manager (Dashboard → API Keys → key → allow usage command), then press Verify.",
    )
    hint.style.margin = "0"
    card.append(hint)
    return card
  }

  if (data.usageStatus === "error") {
    card.append(banner("error", `Could not read usage: ${data.usageError ?? "unknown error"}`))
    return card
  }

  const usage = data.usage
  if (!usage || usage.allowed !== true) {
    card.append(el("p", "muted small", "No usage data returned."))
    return card
  }

  const personal = usage.personal
  const hasPersonal = Boolean(personal && personal.enabled)
  const providers = Array.isArray(usage.providers) ? usage.providers : []

  if (hasPersonal) {
    const stats = el("div", "stats")
    const addStat = (label, spent, limit, exceeded) => {
      const stat = el("div", "stat")
      stat.append(el("div", "k", label))
      stat.append(el("div", "v", formatUsd(spent)))
      stat.append(
        el(
          "div",
          "s",
          `${limit !== null && limit !== undefined && limit > 0 ? `of ${formatUsd(limit)}` : "no limit"}${exceeded ? " · exceeded" : ""}`,
        ),
      )
      stats.append(stat)
    }
    addStat("Daily", personal.dailySpentUsd ?? 0, personal.dailyLimitUsd, personal.dailyExceeded)
    addStat("Weekly", personal.weeklySpentUsd ?? 0, personal.weeklyLimitUsd, personal.weeklyExceeded)
    if (
      (personal.fiveHourLimitUsd ?? null) !== null ||
      (personal.fiveHourSpentUsd ?? null) !== null
    ) {
      addStat("5-hour", personal.fiveHourSpentUsd ?? 0, personal.fiveHourLimitUsd, personal.fiveHourExceeded)
    }
    card.append(stats)
  }

  if (providers.length > 0) {
    for (const snapshot of providers) {
      const group = el("div", "quota-group")
      const groupHead = el("div", "quota-head")
      const title = `${titleCase(snapshot.provider)}${snapshot.plan ? ` · ${snapshot.plan}` : ""}`
      groupHead.append(el("h3", null, title))
      if (snapshot.connectionId) {
        groupHead.append(el("span", "muted small mono", String(snapshot.connectionId).slice(0, 12)))
      }
      group.append(groupHead)
      const quotas = snapshot.quotas && typeof snapshot.quotas === "object" ? snapshot.quotas : {}
      const entries = Object.entries(quotas)
      if (entries.length === 0) {
        group.append(el("div", "muted small", "No cached quota for this connection yet."))
      }
      for (const [name, quota] of entries) {
        const row = el("div", "quota-row")
        const left = el("div", "quota-name", name)
        const parts = []
        if (Number.isFinite(quota?.usedPercentage)) parts.push(`${Math.round(quota.usedPercentage)}% used`)
        else if (Number.isFinite(quota?.used) && Number.isFinite(quota?.total) && quota.total > 0) {
          parts.push(`${Math.round((quota.used / quota.total) * 100)}% used`)
        } else if (Number.isFinite(quota?.remainingPercentage)) {
          parts.push(`${Math.round(quota.remainingPercentage)}% left`)
        }
        if (Number.isFinite(quota?.used) && Number.isFinite(quota?.total)) {
          parts.push(`${Math.round(quota.used)} / ${Math.round(quota.total)}`)
        }
        const reset = fmtReset(quota?.resetAt)
        if (reset) parts.push(reset)
        const right = el("div", "quota-value", parts.join(" · ") || "—")
        row.append(left, right)
        group.append(row)
      }
      card.append(group)
    }
  }

  if (!hasPersonal && providers.length === 0) {
    const note = el(
      "p",
      "muted small",
      "No usage data available yet — this key has no personal limits and OmniRoute has no cached provider quotas.",
    )
    note.style.margin = "0"
    card.append(note)
  }

  return card
}

function defaultTestModel(data) {
  if (ui.testModelTouched && ui.testModel) return ui.testModel
  const models = data.models ?? []
  return (models.find((model) => !model.hidden) ?? models[0])?.id ?? ""
}

function renderTestCard(state) {
  const data = state.data
  const card = el("section", "card")
  const head = el("div", "card-head")
  head.append(el("h2", null, "Test call"))
  card.append(head)

  const row = el("div", "row")
  const select = document.createElement("select")
  select.id = "test-model"
  const current = defaultTestModel(data)
  for (const model of data.models ?? []) {
    const option = document.createElement("option")
    option.value = model.id
    option.textContent = model.hidden ? `${model.name} — ${model.id} (hidden)` : `${model.name} — ${model.id}`
    option.selected = model.id === current
    select.append(option)
  }
  select.addEventListener("change", () => {
    ui.testModel = select.value
    ui.testModelTouched = true
  })
  const running = state.busy === "test"
  row.append(
    select,
    button(running ? "Calling…" : "Run test call", "btn", () => void controller.runTest(select.value), running || !data.models?.length),
  )
  card.append(row)

  const hint = el(
    "p",
    "muted small",
    "Sends one 64-token chat completion through your OmniRoute gateway and shows the reply, token counts, and latency.",
  )
  hint.style.margin = "8px 0 0"
  card.append(hint)

  const result = state.testResult
  if (result) {
    const box = el("div", `result ${result.ok ? "good" : "bad"}`)
    if (result.ok) {
      box.append(el("div", "result-title", `Reply: “${result.text || "(empty reply)"}”`))
      const kv = el("dl", "kv")
      const add = (key, value, mono = false) => {
        kv.append(el("dt", null, key))
        kv.append(el("dd", mono ? "mono" : null, value))
      }
      const tokens =
        result.promptTokens !== null || result.completionTokens !== null
          ? `${result.promptTokens ?? 0} in / ${result.completionTokens ?? 0} out`
          : "not reported"
      add("Model", result.model)
      add("Tokens", tokens)
      if (result.provider || result.upstreamModel) {
        add("Route", [result.provider, result.upstreamModel].filter(Boolean).join(" · "))
      }
      add("Request id", result.requestId ?? "not returned", true)
      add("Latency", `${result.latencyMs} ms`)
      box.append(kv)
    } else {
      const tag = result.errorType ? ` (${result.errorType})` : result.status ? ` (HTTP ${result.status})` : ""
      box.append(el("div", "result-title", `Test call failed${tag}`))
      box.append(el("div", null, result.error ?? "Unknown error"))
      if (result.requestId) box.append(el("div", "mono small", `request id ${result.requestId}`))
    }
    card.append(box)
  }
  return card
}

function renderModelsCard(state) {
  const data = state.data
  const card = el("section", "card")
  const head = el("div", "card-head")
  head.append(el("h2", null, "Models"))
  const hiddenCount = data.catalog?.hiddenCount ?? 0
  const registeredCount = data.catalog?.registeredCount ?? 0
  head.append(
    el(
      "span",
      "muted small",
      `${data.catalog?.count ?? data.models?.length ?? 0} models${hiddenCount ? ` · ${hiddenCount} hidden` : ""} · ${registeredCount} in picker`,
    ),
  )
  card.append(head)

  const tools = el("div", "model-tools")
  const search = document.createElement("input")
  search.type = "text"
  search.id = "model-filter"
  search.placeholder = "Filter by name or id"
  search.value = state.filter
  search.addEventListener("input", () => controller.setFilter(search.value))
  tools.append(search)
  const checkLabel = el("label", "check")
  const check = document.createElement("input")
  check.type = "checkbox"
  check.checked = state.showHidden
  check.addEventListener("change", () => controller.setShowHidden(check.checked))
  checkLabel.append(check, el("span", null, "Show hidden"))
  tools.append(checkLabel)
  tools.append(
    button(
      state.busy === "catalog" ? "Refreshing…" : "Refresh catalog",
      "btn",
      () => void controller.refreshCatalog(),
      state.busy === "catalog" || !data.key?.present,
    ),
  )
  card.append(tools)

  const visible = controller.visibleModels()
  const list = el("div", "model-list")
  if (visible.length === 0) {
    const empty = el(
      "div",
      "muted small",
      (data.models ?? []).length === 0
        ? data.key?.present
          ? "No models discovered yet — press Refresh catalog."
          : "Connect your OmniRoute gateway to load models."
        : "No models match this filter.",
    )
    empty.style.padding = "10px"
    list.append(empty)
  }
  for (const model of visible.slice(0, 400)) {
    const row = el("div", model.hidden ? "model is-hidden" : "model")
    const main = el("div", "model-main")
    main.append(el("div", "model-name", model.name), el("div", "model-id", model.id))
    const meta = el("div", "model-meta")
    meta.append(badge(`${fmtTokens(model.context)} ctx`), badge(`${fmtTokens(model.output)} out`))
    if (model.vision) meta.append(badge("vision", "vision"))
    if (model.tools === false) meta.append(badge("no tools", "warn"))
    if (model.reasoning?.length) {
      const levels = badge(
        model.reasoning.length > 1
          ? `thinking: ${model.reasoning[0]}…${model.reasoning[model.reasoning.length - 1]}`
          : `thinking: ${model.reasoning[0]}`,
      )
      levels.title = model.reasoning.join(", ")
      meta.append(levels)
    }
    if (model.hidden) meta.append(badge("hidden", "warn"))
    main.append(meta)
    const toggle = button(
      model.hidden ? "Show" : "Hide",
      "btn small-btn subtle",
      () => void controller.toggleHidden(model.id, !model.hidden),
      state.busy === `hidden:${model.id}`,
    )
    row.append(main, toggle)
    list.append(row)
  }
  card.append(list)

  const foot = el(
    "p",
    "muted small",
    `Catalog updated ${fmtTime(data.catalog?.fetchedAt)}${data.catalog?.stale ? " · showing cached snapshot" : ""}. Only chat models are registered.`,
  )
  foot.style.margin = "8px 0 0"
  card.append(foot)
  if (data.catalog?.error) {
    const warn = banner("error", `Catalog refresh failed: ${data.catalog.error}`)
    warn.style.margin = "8px 0 0"
    card.append(warn)
  }
  return card
}

function render() {
  const state = controller.snapshot()
  const previousActive = document.activeElement?.id ?? null
  let selection = null
  if (previousActive && typeof document.activeElement?.selectionStart === "number") {
    selection = [document.activeElement.selectionStart, document.activeElement.selectionEnd]
  }
  const previousList = root.querySelector(".model-list")
  const scrollTop = previousList?.scrollTop ?? 0

  const frag = document.createDocumentFragment()
  const hero = el("div", "hero")
  const logo = el("span", "logo")
  logo.innerHTML = LOGO_SVG
  hero.append(logo, el("h1", null, "OmniRoute"))
  frag.append(hero)
  const lede = el(
    "p",
    "lede",
    "Connect your OmniRoute gateway as the OpenCode provider ",
  )
  lede.append(el("code", null, "omniroute"), " with its live model catalog, test call, and usage monitor.")
  frag.append(lede)

  if (state.loading && !state.data) {
    frag.append(el("p", "muted", "Loading OmniRoute…"))
    root.replaceChildren(frag)
    return
  }

  if (!state.data) {
    frag.append(banner("error", state.error ?? "Could not load OmniRoute state."))
    frag.append(button("Retry", "btn", () => void controller.refresh()))
    root.replaceChildren(frag)
    return
  }

  if (state.notice) frag.append(banner("notice", state.notice))
  if (state.error) frag.append(banner("error", state.error))

  frag.append(renderConnectionCard(state))
  if (state.data.key?.present) {
    frag.append(renderUsageCard(state))
    frag.append(renderTestCard(state))
  }
  frag.append(renderModelsCard(state))

  const footer = el("div", "footer")
  footer.append(
    `Provider id ${state.data.providerID} · Base URL ${state.data.baseURL} · key file ${state.data.key?.path ?? ""} · cache ${state.data.paths?.cache ?? ""}`,
  )
  frag.append(footer)

  root.replaceChildren(frag)

  const newList = root.querySelector(".model-list")
  if (newList && scrollTop) newList.scrollTop = scrollTop
  if (previousActive) {
    const active = document.getElementById(previousActive)
    if (active) {
      active.focus()
      if (selection && typeof active.setSelectionRange === "function") {
        try {
          active.setSelectionRange(selection[0], selection[1])
        } catch {}
      }
    }
  }
}

async function callService(path, options = {}) {
  const result = await host.serviceRequest({
    method: options.method ?? "GET",
    path,
    body: options.body,
  })
  let parsed = null
  try {
    parsed = result.body ? JSON.parse(result.body) : null
  } catch {}
  if (result.status >= 400) {
    throw new Error(parsed?.error ?? `request failed: HTTP ${result.status}`)
  }
  return parsed
}

controller = createPanelController({ call: callService, onChange: render })

host.onReady((payload) => {
  applyHostReady(payload, document.documentElement)
})

render()
void controller.refresh()
