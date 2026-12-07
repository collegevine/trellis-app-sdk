export async function uploadDemoAttachment(conversationId, file, signal) {
  const query = new URLSearchParams({
    conversationId,
    attachmentId: crypto.randomUUID(),
    filename: file.name,
    contentType: file.type || "text/plain"
  })
  const response = await fetch(`/api/attachment?${query}`, {
    method: "PUT", body: file, signal,
    headers: { "Content-Type": "application/octet-stream" },
    cache: "no-store"
  })
  if (!response.ok) throw new Error("Couldn't upload the selected file.")
  return response.json()
}
