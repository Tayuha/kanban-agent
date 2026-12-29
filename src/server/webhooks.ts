import type { WebhookEvent, WebhookKind, WebhookTarget } from "../shared/types.ts"

export const MAX_WEBHOOKS = 10
export const WEBHOOK_TIMEOUT_MS = 5_000
export const MAX_WEBHOOK_URL_LENGTH = 2048

export const WEBHOOK_KINDS: readonly WebhookKind[] = ["generic", "discord", "slack"]
export const WEBHOOK_EVENTS: readonly WebhookEvent[] = ["agent_idle", "moved_to_qa", "task_completed"]

/**
 * Strict outbound webhook URL allowlist:
 * - https:// anywhere
 * - http:// only for the IPv4 loopback address (local test receivers)
 * Rejects credentials, whitespace/control characters, and every other scheme.
 */
export function isAllowedWebhookUrl(raw: unknown): boolean {
  if (typeof raw !== "string") return false
  const value = raw.trim()
  if (!value || value.length > MAX_WEBHOOK_URL_LENGTH) return false
  if (/[\s\x00-\x1f\x7f]/.test(value)) return false
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  if (parsed.username || parsed.password) return false
  if (parsed.protocol === "https:") return Boolean(parsed.hostname)
  if (parsed.protocol === "http:") return parsed.hostname === "127.0.0.1"
  return false
}

export function normalizeWebhookTarget(raw: unknown): WebhookTarget | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const id = typeof rec.id === "string" ? rec.id.trim() : ""
  const name = typeof rec.name === "string" ? rec.name.trim().slice(0, 80) : ""
  const url = typeof rec.url === "string" ? rec.url.trim() : ""
  if (!id || !name || !isAllowedWebhookUrl(url)) return undefined
  const kind: WebhookKind =
    typeof rec.kind === "string" && (WEBHOOK_KINDS as readonly string[]).includes(rec.kind)
      ? (rec.kind as WebhookKind)
      : "generic"
  const events: WebhookEvent[] = []
  if (Array.isArray(rec.events)) {
    for (const item of rec.events) {
      if (
        typeof item === "string" &&
        (WEBHOOK_EVENTS as readonly string[]).includes(item) &&
        !events.includes(item as WebhookEvent)
      ) {
        events.push(item as WebhookEvent)
      }
    }
  }
  if (events.length === 0) return undefined
  return {
    id,
    name,
    url,
    kind,
    events,
    enabled: rec.enabled !== false,
  }
}

export function sanitizeWebhooks(raw: unknown): WebhookTarget[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const targets: WebhookTarget[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (targets.length >= MAX_WEBHOOKS) break
    const target = normalizeWebhookTarget(item)
    if (!target || seen.has(target.id)) continue
    seen.add(target.id)
    targets.push(target)
  }
  return targets.length > 0 ? targets : undefined
}

export type WebhookMessage = {
  title: string
  message: string
  projectID?: string
  projectName?: string
  taskID?: string
  taskTitle?: string
  taskStatus?: string
  fromCategoryID?: string
  toCategoryID?: string
}

export type WebhookPayload = WebhookMessage & {
  event: WebhookEvent | "test"
  timestamp: number
}

export type WebhookDeliveryResult = {
  id: string
  name: string
  ok: boolean
  status?: number
  error?: string
}

export type SendWebhookOptions = {
  timeoutMs?: number
  fetchImpl?: typeof fetch
  timestamp?: number
}

function formatText(payload: WebhookPayload): string {
  const heading = payload.title.trim()
  const body = payload.message.trim()
  return heading ? `${heading}\n${body}` : body
}

/** Builds the provider-specific JSON body without performing network I/O. */
export function buildWebhookBody(target: Pick<WebhookTarget, "kind">, payload: WebhookPayload): Record<string, unknown> {
  if (target.kind === "discord") {
    return { content: formatText(payload).slice(0, 2000) }
  }
  if (target.kind === "slack") {
    return { text: formatText(payload).slice(0, 4000) }
  }
  return {
    event: payload.event,
    title: payload.title,
    message: payload.message,
    timestamp: payload.timestamp,
    ...(payload.projectID ? { projectID: payload.projectID } : {}),
    ...(payload.projectName ? { projectName: payload.projectName } : {}),
    ...(payload.taskID ? { taskID: payload.taskID } : {}),
    ...(payload.taskTitle ? { taskTitle: payload.taskTitle } : {}),
    ...(payload.taskStatus ? { taskStatus: payload.taskStatus } : {}),
    ...(payload.fromCategoryID ? { fromCategoryID: payload.fromCategoryID } : {}),
    ...(payload.toCategoryID ? { toCategoryID: payload.toCategoryID } : {}),
  }
}

/**
 * Delivers one webhook payload. Never throws: network failures, non-2xx responses,
 * and the 5s timeout all resolve to a structured failure result.
 */
export async function sendWebhook(
  target: WebhookTarget,
  payload: WebhookPayload,
  options: SendWebhookOptions = {},
): Promise<WebhookDeliveryResult> {
  if (!isAllowedWebhookUrl(target.url)) {
    return { id: target.id, name: target.name, ok: false, error: "Invalid webhook URL." }
  }
  const timeoutMs =
    typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : WEBHOOK_TIMEOUT_MS
  const fetchImpl = options.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    const res = await fetchImpl(target.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "kanban-agent",
      },
      body: JSON.stringify(buildWebhookBody(target, payload)),
      redirect: "error",
      signal: controller.signal,
    })
    void res.body?.cancel().catch(() => undefined)
    if (!res.ok) {
      return {
        id: target.id,
        name: target.name,
        ok: false,
        status: res.status,
        error: `Webhook responded with HTTP ${res.status}.`,
      }
    }
    return { id: target.id, name: target.name, ok: true, status: res.status }
  } catch (error) {
    const reason = controller.signal.aborted
      ? `Webhook timed out after ${timeoutMs}ms.`
      : error instanceof Error
        ? error.message
        : String(error)
    return { id: target.id, name: target.name, ok: false, error: reason }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Fire-and-forget friendly dispatcher: only enabled targets subscribed to `event`
 * are contacted, all in parallel. Never rejects.
 */
export async function dispatchWebhookEvent(
  targets: readonly WebhookTarget[],
  event: WebhookEvent,
  message: WebhookMessage,
  options: SendWebhookOptions = {},
): Promise<WebhookDeliveryResult[]> {
  const payload: WebhookPayload = {
    ...message,
    event,
    timestamp: options.timestamp ?? Date.now(),
  }
  const eligible = targets.filter(
    (target) => target.enabled && target.events.includes(event) && isAllowedWebhookUrl(target.url),
  )
  if (eligible.length === 0) return []
  return Promise.all(eligible.map((target) => sendWebhook(target, payload, options)))
}
