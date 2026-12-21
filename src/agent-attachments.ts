export const MAX_TURN_ATTACHMENTS = 5
export const MAX_INPUT_ATTACHMENT_BYTES = 10 * 1024 * 1024

/** A short-lived upload URL, or confirmation that an earlier attempt already succeeded. */
export type AgentAttachmentTicket =
  | { id: string; ready: true }
  | { id: string; ready: false; upload_url: string; expires_at: string }

// Validate at both the app server and browser. Never include a capability URL in an error.
export function parseAttachmentTicket(data: unknown, id: string): AgentAttachmentTicket | undefined {
  if (!data || typeof data !== "object") return
  const ticket = data as Partial<AgentAttachmentTicket>
  if (ticket.id !== id) return
  if (ticket.ready === true) return { id, ready: true }
  if (ticket.ready !== false || typeof ticket.upload_url !== "string" ||
      typeof ticket.expires_at !== "string" || !Number.isFinite(Date.parse(ticket.expires_at))) return

  const url = URL.parse(ticket.upload_url)
  const loopback = url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  if (!url || !(url.protocol === "https:" || loopback) || url.username || url.password || url.hash || !url.search) return
  return { id, ready: false, upload_url: ticket.upload_url, expires_at: ticket.expires_at }
}
