// Zero-dependency ZIP reader for Spotify data export archives.
// Supports Stored (method 0) and Deflate (method 8) via native DecompressionStream('deflate-raw').

export type ZipJsonEntry = {
  name: string
  baseName: string
  text: string
}

const EOCD_SIG = 0x06054b50
const CENTRAL_SIG = 0x02014b50
const LOCAL_SIG = 0x04034b50
const MAX_JSON_ENTRY_BYTES = 32 * 1024 * 1024
const MAX_TOTAL_DECOMPRESSED = 96 * 1024 * 1024

function findEocd(view: DataView): number {
  const minOffset = Math.max(0, view.byteLength - 65557)
  for (let i = view.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      const commentLen = view.getUint16(i + 20, true)
      if (i + 22 + commentLen === view.byteLength) return i
    }
  }
  return -1
}

async function inflateRaw(compressed: Uint8Array, limit: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Este navegador não suporta descompactação ZIP nativa. Extraia os arquivos .json e importe-os diretamente.')
  }
  const stream = new Blob([compressed as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) throw new Error('Arquivo JSON grande demais dentro do ZIP.')
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

export function isZipBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05)
}

export async function extractJsonFromZip(
  buffer: ArrayBuffer,
  shouldInclude: (baseName: string, fullPath: string) => boolean = (base) => base.toLowerCase().endsWith('.json'),
): Promise<ZipJsonEntry[]> {
  const bytes = new Uint8Array(buffer)
  if (bytes.byteLength < 22) throw new Error('Arquivo ZIP vazio ou corrompido.')
  const view = new DataView(buffer)
  const eocdOffset = findEocd(view)
  if (eocdOffset < 0) throw new Error('Arquivo ZIP inválido ou incompleto.')

  const entryCount = view.getUint16(eocdOffset + 10, true)
  const cdSize = view.getUint32(eocdOffset + 12, true)
  const cdOffset = view.getUint32(eocdOffset + 16, true)
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || entryCount === 0xffff) {
    throw new Error('Arquivos ZIP64 não são suportados diretamente. Extraia a pasta e selecione os arquivos .json.')
  }
  if (cdOffset + cdSize > bytes.byteLength) throw new Error('Estrutura interna do ZIP inválida.')

  const decoder = new TextDecoder('utf-8')
  const results: ZipJsonEntry[] = []
  let cursor = cdOffset
  let totalDecompressed = 0

  for (let i = 0; i < entryCount && cursor + 46 <= cdOffset + cdSize; i++) {
    if (view.getUint32(cursor, true) !== CENTRAL_SIG) break
    const method = view.getUint16(cursor + 10, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const uncompressedSize = view.getUint32(cursor + 24, true)
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    const localHeaderOffset = view.getUint32(cursor + 42, true)

    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen)
    const fullName = decoder.decode(nameBytes)
    cursor += 46 + nameLen + extraLen + commentLen

    if (fullName.endsWith('/') || fullName.includes('__MACOSX/')) continue
    const baseName = fullName.split('/').pop() || fullName
    if (!baseName.toLowerCase().endsWith('.json')) continue
    if (!shouldInclude(baseName, fullName)) continue
    if (uncompressedSize > MAX_JSON_ENTRY_BYTES || totalDecompressed + uncompressedSize > MAX_TOTAL_DECOMPRESSED) continue

    if (localHeaderOffset + 30 > bytes.byteLength || view.getUint32(localHeaderOffset, true) !== LOCAL_SIG) continue
    const localNameLen = view.getUint16(localHeaderOffset + 26, true)
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > bytes.byteLength) continue

    const slice = bytes.subarray(dataStart, dataEnd)
    let raw: Uint8Array
    if (method === 0) {
      raw = slice
    } else if (method === 8) {
      raw = await inflateRaw(slice, MAX_JSON_ENTRY_BYTES)
    } else {
      continue
    }
    totalDecompressed += raw.byteLength
    if (totalDecompressed > MAX_TOTAL_DECOMPRESSED) break
    results.push({ name: fullName, baseName, text: decoder.decode(raw) })
  }

  return results
}
