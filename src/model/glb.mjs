/**
 * GLB (binary glTF 2.0) container parser.
 *
 * A GLB is a 12-byte header followed by length-prefixed chunks:
 *   header: magic "glTF", version, total length (all little-endian uint32)
 *   chunk:  uint32 length, uint32 type, then `length` bytes
 *
 * The JSON chunk must come first; the BIN chunk is optional. Chunk lengths
 * include the 4-byte padding required by the spec, so BIN bytes are returned
 * exactly as stored (trailing zeros may be real vertex data).
 */

const MAGIC = 0x46546c67 // "glTF" little-endian
const JSON_CHUNK = 0x4e4f534a // "JSON"
const BIN_CHUNK = 0x004e4942 // "BIN\0"

function bytesOf(buffer) {
  if (buffer instanceof Uint8Array) return buffer
  if (buffer instanceof ArrayBuffer) return new Uint8Array(buffer)
  throw new TypeError("GLB: expected a Buffer, Uint8Array or ArrayBuffer")
}

/** True when the first four bytes are the GLB magic. */
export function isGlb(buffer) {
  try {
    const bytes = bytesOf(buffer)
    if (bytes.byteLength < 4) return false
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true) === MAGIC
  } catch {
    return false
  }
}

/**
 * Parse a GLB into its JSON document and optional binary chunk.
 *
 * @param {Buffer|Uint8Array|ArrayBuffer} buffer
 * @returns {{version: number, length: number, json: object, bin: Uint8Array|null}}
 */
export function parseGlb(buffer) {
  const bytes = bytesOf(buffer)
  if (bytes.byteLength < 12) throw new Error("GLB: header is truncated (need 12 bytes)")

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, true) !== MAGIC) throw new Error("GLB: bad magic (expected glTF)")
  const version = view.getUint32(4, true)
  if (version !== 2) throw new Error(`GLB: unsupported version ${version} (expected 2)`)
  const length = view.getUint32(8, true)
  if (length < 12) throw new Error(`GLB: invalid total length ${length}`)
  if (length > bytes.byteLength) {
    throw new Error(`GLB: truncated file (header says ${length} bytes, got ${bytes.byteLength})`)
  }

  let offset = 12
  let json = null
  let bin = null
  let chunkIndex = 0

  while (offset < length) {
    if (offset + 8 > length) throw new Error(`GLB: truncated chunk header at byte ${offset}`)
    const chunkLength = view.getUint32(offset, true)
    const chunkType = view.getUint32(offset + 4, true)
    const dataStart = offset + 8
    const dataEnd = dataStart + chunkLength
    if (dataEnd > length) {
      throw new Error(`GLB: chunk ${chunkIndex} overruns file (${dataEnd} > ${length})`)
    }

    // The JSON chunk is mandatory and must be the first chunk.
    if (chunkIndex === 0 && chunkType !== JSON_CHUNK) {
      throw new Error("GLB: first chunk must be JSON")
    }

    if (chunkType === JSON_CHUNK) {
      if (json !== null) throw new Error("GLB: duplicate JSON chunk")
      const raw = new Uint8Array(bytes.buffer, bytes.byteOffset + dataStart, chunkLength)
      let text
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(raw)
      } catch (e) {
        throw new Error(`GLB: JSON chunk is not valid UTF-8: ${e.message}`)
      }
      // JSON chunks are padded with spaces; NULs and a BOM also show up in
      // files written by older exporters.
      text = text.replace(/^\uFEFF/, "").replace(/\u0000+$/u, "").trim()
      if (text === "") throw new Error("GLB: JSON chunk is empty")
      try {
        json = JSON.parse(text)
      } catch (e) {
        throw new Error(`GLB: JSON chunk is not valid JSON: ${e.message}`)
      }
      if (!json || typeof json !== "object" || Array.isArray(json)) {
        throw new Error("GLB: JSON chunk must contain an object")
      }
    } else if (chunkType === BIN_CHUNK) {
      if (bin !== null) throw new Error("GLB: duplicate BIN chunk")
      bin = bytes.subarray(dataStart, dataEnd)
    }
    // Unknown chunks are allowed by the spec and skipped.

    offset = dataEnd
    chunkIndex++
  }

  if (!json) throw new Error("GLB: missing JSON chunk")
  return { version, length, json, bin }
}
