export const MAX_TURN_ATTACHMENTS = 5
export const MAX_INPUT_ATTACHMENT_BYTES = 10 * 1024 * 1024

const extensionsByType = {
  "text/plain": "txt md markdown py js ts jsx tsx rb go rs java c cpp h hpp cs swift kt r sql sh bash zsh html htm css scss less xml svg yaml yml toml ini cfg conf dockerfile",
  "text/csv": "csv",
  "text/tab-separated-values": "tsv",
  "application/json": "json",
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-excel.sheet.macroenabled.12": "xlsm",
  "image/jpeg": "jpg jpeg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "application/zip": "zip",
  "application/x-tar": "tar",
  "application/gzip": "gz tgz"
}

const typeByExtension = new Map(Object.entries(extensionsByType).flatMap(([type, extensions]) =>
  extensions.split(" ").map((extension) => [extension, type] as const)
))

export const AGENT_ATTACHMENT_ACCEPT = [...typeByExtension.keys()].map((extension) => `.${extension}`).join(",")

export function attachmentContentType(name: string): string | undefined {
  const dot = name.lastIndexOf(".")
  return dot > 0 ? typeByExtension.get(name.slice(dot + 1).toLowerCase()) : undefined
}
