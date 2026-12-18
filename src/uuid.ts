const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function canonicalUuid(id: unknown): string | undefined {
  if (typeof id === "string" && UUID.test(id) && id !== "00000000-0000-0000-0000-000000000000") {
    return id.toLowerCase()
  }
}
