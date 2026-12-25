import { randomBytes, timingSafeEqual } from "node:crypto"
import { readFile, rm, writeFile } from "node:fs/promises"
import type { IncomingMessage } from "node:http"
import { join } from "node:path"

export const TOKEN_COOKIE_NAME = "kanban_token"
const ALLOWED_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i
const ALLOWED_ORIGIN_RE = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i

export type ServerRuntimeInfo = {
  url: string
  host: string
  port: number
  pid: number
  token: string
  startedAt: number
}

export function generateToken(): string {
  return randomBytes(32).toString("hex")
}

export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8")
  const bufB = Buffer.from(b, "utf8")
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

export function isAllowedHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false
  return ALLOWED_HOST_RE.test(hostHeader.trim())
}

export function isAllowedOrigin(
  originHeader: string | undefined,
  hostHeader: string | undefined,
): boolean {
  if (!originHeader) return true
  const origin = originHeader.trim()
  if (!ALLOWED_ORIGIN_RE.test(origin)) return false
  if (!hostHeader || !isAllowedHost(hostHeader)) return false
  try {
    const parsedOrigin = new URL(origin)
    const parsedHost = new URL(`http://${hostHeader.trim()}`)
    const originPort = parsedOrigin.port || "80"
    const hostPort = parsedHost.port || "80"
    return originPort === hostPort
  } catch {
    return false
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {}
  if (!header) return cookies
  for (const part of header.split(";")) {
    const index = part.indexOf("=")
    if (index <= 0) continue
    const key = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (key) {
      try {
        cookies[key] = decodeURIComponent(value)
      } catch {
        cookies[key] = value
      }
    }
  }
  return cookies
}

export function extractAuthToken(req: IncomingMessage): string | undefined {
  const auth = req.headers.authorization
  if (auth && auth.startsWith("Bearer ")) {
    const token = auth.slice("Bearer ".length).trim()
    if (token) return token
  }
  const cookies = parseCookies(req.headers.cookie)
  return cookies[TOKEN_COOKIE_NAME]
}

export function isAuthorized(req: IncomingMessage, expectedToken: string): boolean {
  const presented = extractAuthToken(req)
  if (!presented) return false
  return safeEqual(presented, expectedToken)
}

export function serverInfoPath(configDir: string): string {
  return join(configDir, "server.json")
}

export async function writeServerInfo(configDir: string, info: ServerRuntimeInfo): Promise<void> {
  await writeFile(serverInfoPath(configDir), JSON.stringify(info, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  })
}

export async function readServerInfo(configDir: string): Promise<ServerRuntimeInfo | undefined> {
  try {
    const raw = await readFile(serverInfoPath(configDir), "utf8")
    const parsed = JSON.parse(raw) as Partial<ServerRuntimeInfo>
    if (
      typeof parsed.url === "string" &&
      typeof parsed.token === "string" &&
      typeof parsed.port === "number"
    ) {
      return parsed as ServerRuntimeInfo
    }
    return undefined
  } catch {
    return undefined
  }
}

export async function removeServerInfo(configDir: string): Promise<void> {
  await rm(serverInfoPath(configDir), { force: true }).catch(() => undefined)
}
