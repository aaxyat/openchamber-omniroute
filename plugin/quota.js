// Pure helpers shared by the panel (browser bundle) and the service. No Node
// imports allowed here.

export function formatUsd(value) {
  if (!Number.isFinite(value)) return "$0.00"
  if (value !== 0 && Math.abs(value) < 0.01) return `$${value.toFixed(4)}`
  return `$${value.toFixed(2)}`
}

function clampPercent(value) {
  return Math.min(100, Math.max(0, value))
}

function parseResetAt(value) {
  if (value === null || value === undefined || value === "") return null
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null
    return Math.floor(value < 1e12 ? value * 1000 : value)
  }
  const text = String(value).trim()
  if (!text) return null
  if (/^\d+$/.test(text)) {
    const number = Number(text)
    return number > 0 ? Math.floor(number < 1e12 ? number * 1000 : number) : null
  }
  const ms = Date.parse(text)
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : null
}

function windowSecondsFor(name) {
  const lower = String(name).toLowerCase()
  if (lower.includes("5h") || lower.includes("session")) return 18000
  if (lower.includes("weekly") || lower.includes("7d")) return 604800
  if (lower.includes("monthly") || lower.includes("30d")) return 2592000
  if (lower.includes("daily") || lower.includes("24h")) return 86400
  return null
}

function spendWindow({ spent, limit, resetAt, windowSeconds }) {
  const hasLimit = Number.isFinite(limit) && limit > 0
  const hasSpent = Number.isFinite(spent) && spent >= 0
  if (!hasLimit && !(hasSpent && spent > 0)) return null
  const window = {
    usedPercent: hasLimit ? clampPercent((spent / limit) * 100) : null,
    valueLabel: hasLimit
      ? `${formatUsd(spent)} of ${formatUsd(limit)}`
      : `${formatUsd(spent)} spent`,
    value: { kind: "spend", spent: hasSpent ? spent : 0, limit: hasLimit ? limit : null },
  }
  if (resetAt !== null) window.resetAt = resetAt
  if (windowSeconds) window.windowSeconds = windowSeconds
  return window
}

function quotaUsedPercent(quota) {
  if (!quota) return null
  if (Number.isFinite(quota.usedPercentage)) return clampPercent(quota.usedPercentage)
  if (Number.isFinite(quota.used) && Number.isFinite(quota.total) && quota.total > 0) {
    return clampPercent((quota.used / quota.total) * 100)
  }
  if (Number.isFinite(quota.remainingPercentage)) {
    return clampPercent(100 - quota.remainingPercentage)
  }
  if (Number.isFinite(quota.remaining) && quota.remaining >= 0 && quota.remaining <= 100) {
    return clampPercent(100 - quota.remaining)
  }
  return null
}

function quotaLabel(quota) {
  if (!quota) return null
  if (Number.isFinite(quota.used) && Number.isFinite(quota.total)) {
    return `${Math.round(quota.used)} / ${Math.round(quota.total)}`
  }
  if (Number.isFinite(quota.remainingPercentage)) {
    return `${Math.round(quota.remainingPercentage)}% left`
  }
  if (Number.isFinite(quota.remaining) && quota.remaining >= 0 && quota.remaining <= 100) {
    return `${Math.round(quota.remaining)}% left`
  }
  return null
}

function titleCase(value) {
  const text = String(value ?? "").trim()
  if (!text) return "Provider"
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// Maps OmniRoute's om-usage?format=json payload onto OpenChamber's quota
// windows:
// - personal daily / weekly / 5-hour USD limits become spend windows
// - each provider connection's quota snapshot becomes one window per quota
//   (e.g. "Claude session (5h)", "Claude weekly (7d)")
// OpenChamber caps a provider at 32 windows and 128-character names.
export function usageWindows(usage) {
  if (!usage || usage.allowed !== true) return null
  const windows = {}

  const personal = usage.personal
  if (personal && personal.enabled) {
    const daily = spendWindow({
      spent: personal.dailySpentUsd,
      limit: personal.dailyLimitUsd,
      resetAt: parseResetAt(personal.dailyResetAtIso),
      windowSeconds: 86400,
    })
    if (daily) windows.Daily = daily
    const weekly = spendWindow({
      spent: personal.weeklySpentUsd,
      limit: personal.weeklyLimitUsd,
      resetAt: parseResetAt(personal.weeklyResetAtIso),
      windowSeconds: 604800,
    })
    if (weekly) windows.Weekly = weekly
    const fiveHour = spendWindow({
      spent: personal.fiveHourSpentUsd,
      limit: personal.fiveHourLimitUsd,
      resetAt: parseResetAt(personal.fiveHourResetAtIso),
      windowSeconds: 18000,
    })
    if (fiveHour) windows["5-hour"] = fiveHour
  }

  const snapshots = Array.isArray(usage.providers)
    ? usage.providers
    : usage.provider
      ? [usage.provider]
      : []
  for (const snapshot of snapshots) {
    if (!snapshot || typeof snapshot !== "object") continue
    const providerName = titleCase(snapshot.provider)
    const quotas = snapshot.quotas && typeof snapshot.quotas === "object" ? snapshot.quotas : {}
    for (const [name, quota] of Object.entries(quotas)) {
      if (Object.keys(windows).length >= 32) break
      const usedPercent = quotaUsedPercent(quota)
      const resetAt = parseResetAt(quota?.resetAt)
      const valueLabel = quotaLabel(quota)
      if (usedPercent === null && resetAt === null && valueLabel === null) continue
      let label = `${providerName} ${name}`.slice(0, 128)
      if (windows[label]) {
        const suffix = snapshot.connectionId
          ? ` · ${String(snapshot.connectionId).slice(0, 8)}`
          : ` · ${Object.keys(windows).length + 1}`
        label = `${label}${suffix}`.slice(0, 128)
      }
      const window = { usedPercent }
      if (resetAt !== null) window.resetAt = resetAt
      const seconds = windowSecondsFor(name)
      if (seconds) window.windowSeconds = seconds
      if (valueLabel !== null) window.valueLabel = valueLabel
      windows[label] = window
    }
  }

  return Object.keys(windows).length > 0 ? windows : null
}
