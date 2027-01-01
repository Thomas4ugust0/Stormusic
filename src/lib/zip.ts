// Zero-dependency resilient ZIP reader for Spotify data export archives.
// Supports Stored (0) and Deflate (8), ZIP64, data descriptors, Windows path separators,
// nested ZIP archives, CRC-32 verification, and fallback Local File Header recovery.

export type ZipJsonEntry = {
  name: string
  baseName: string
  text: string
  size: number
  crcValid?: boolean
}

export type ZipExtractionReport = {
  entries: ZipJsonEntry[]
  warnings: string[]
  totalEntries: number
  skippedCount: number
  recoveredFromLocalHeaders: boolean
}

const EOCD_SIG = 0x06054b50
const ZIP64_EOCD_LOCATOR_SIG = 0x07064b50
const ZIP64_EOCD_SIG = 0x06064b50
const CENTRAL_SIG = 0x02014b50
const LOCAL_SIG = 0x04034b50

const MAX_JSON_ENTRY_BYTES = 64 * 1024 * 1024
const MAX_TOTAL_DECOMPRESSED = 256 * 1024 * 1024
const MAX_NESTED_ZIP_BYTES = 128 * 1024 * 1024
const MAX_NESTED_DEPTH = 2

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.byteLength; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function readUint64AsSafeNumber(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true)
  const hi = view.getUint32(offset + 4, true)
  if (hi > 0x1fffff) return Number.MAX_SAFE_INTEGER
  return hi * 0x100000000 + lo
}

function findEocd(view: DataView): number {
  const minOffset = Math.max(0, view.byteLength - 65557)
  // First pass: exact EOCD where comment ends cleanly at EOF.
  for (let i = view.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      const commentLen = view.getUint16(i + 20, true)
      if (i + 22 + commentLen === view.byteLength) return i
    }
  }
  // Second pass: tolerate trailing bytes after EOCD if central directory bounds look sane.
  for (let i = view.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      const cdSize = view.getUint32(i + 12, true)
      const cdOffset = view.getUint32(i + 16, true)
      if (cdOffset === 0xffffffff || cdOffset + cdSize <= i + 4) return i
    }
  }
  return -1
}

function parseZip64ExtraField(
  view: DataView,
  extraStart: number,
  extraLen: number,
  values: { uncompressedSize: number; compressedSize: number; localHeaderOffset: number },
) {
  let pos = extraStart
  const end = Math.min(view.byteLength, extraStart + extraLen)
  while (pos + 4 <= end) {
    const headerId = view.getUint16(pos, true)
    const dataSize = view.getUint16(pos + 2, true)
    pos += 4
    if (pos + dataSize > end) break
    if (headerId === 0x0001) {
      let fieldPos = pos
      const fieldEnd = pos + dataSize
      if (values.uncompressedSize === 0xffffffff && fieldPos + 8 <= fieldEnd) {
        values.uncompressedSize = readUint64AsSafeNumber(view, fieldPos)
        fieldPos += 8
      }
      if (values.compressedSize === 0xffffffff && fieldPos + 8 <= fieldEnd) {
        values.compressedSize = readUint64AsSafeNumber(view, fieldPos)
        fieldPos += 8
      }
      if (values.localHeaderOffset === 0xffffffff && fieldPos + 8 <= fieldEnd) {
        values.localHeaderOffset = readUint64AsSafeNumber(view, fieldPos)
      }
      break
    }
    pos += dataSize
  }
}

function decodeZipText(bytes: Uint8Array, utf8Flag: boolean): string {
  if (utf8Flag) {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('latin1').decode(bytes)
  }
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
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
      if (!value || !value.byteLength) continue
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

type ParsedEntryHeader = {
  fullName: string
  baseName: string
  method: number
  flags: number
  expectedCrc: number
  compressedSize: number
  uncompressedSize: number
  dataStart: number
  dataEnd: number
}

function readCentralDirectoryEntries(bytes: Uint8Array, view: DataView, eocdOffset: number, warnings: string[]): ParsedEntryHeader[] | null {
  let entryCount = view.getUint16(eocdOffset + 10, true)
  let cdSize = view.getUint32(eocdOffset + 12, true)
  let cdOffset = view.getUint32(eocdOffset + 16, true)

  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    // Look for ZIP64 End of Central Directory Locator right before EOCD (20 bytes)
    const locatorOffset = eocdOffset - 20
    if (locatorOffset < 0 || view.getUint32(locatorOffset, true) !== ZIP64_EOCD_LOCATOR_SIG) {
      warnings.push('Cabeçalho ZIP64 incompleto; tentando recuperação por varredura local.')
      return null
    }
    const zip64EocdOffset = readUint64AsSafeNumber(view, locatorOffset + 8)
    if (zip64EocdOffset + 56 > bytes.byteLength || view.getUint32(zip64EocdOffset, true) !== ZIP64_EOCD_SIG) {
      warnings.push('Registro ZIP64 EOCD inválido; tentando recuperação por varredura local.')
      return null
    }
    entryCount = readUint64AsSafeNumber(view, zip64EocdOffset + 32)
    cdSize = readUint64AsSafeNumber(view, zip64EocdOffset + 40)
    cdOffset = readUint64AsSafeNumber(view, zip64EocdOffset + 48)
  }

  if (cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > bytes.byteLength) {
    warnings.push('Diretório central do ZIP fora dos limites; tentando recuperação local.')
    return null
  }

  const headers: ParsedEntryHeader[] = []
  let cursor = cdOffset
  const cdEnd = cdOffset + cdSize

  for (let i = 0; i < entryCount && cursor + 46 <= cdEnd; i++) {
    if (view.getUint32(cursor, true) !== CENTRAL_SIG) {
      warnings.push(`Assinatura do diretório central interrompida na entrada ${i + 1}.`)
      break
    }
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const expectedCrc = view.getUint32(cursor + 16, true)
    const sizes = {
      compressedSize: view.getUint32(cursor + 20, true),
      uncompressedSize: view.getUint32(cursor + 24, true),
      localHeaderOffset: view.getUint32(cursor + 42, true),
    }
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    const nameStart = cursor + 46
    const extraStart = nameStart + nameLen
    const nextCursor = extraStart + extraLen + commentLen
    if (nextCursor > cdEnd) break

    if (
      sizes.compressedSize === 0xffffffff ||
      sizes.uncompressedSize === 0xffffffff ||
      sizes.localHeaderOffset === 0xffffffff
    ) {
      parseZip64ExtraField(view, extraStart, extraLen, sizes)
    }

    const rawName = decodeZipText(bytes.subarray(nameStart, nameStart + nameLen), (flags & 0x0800) !== 0)
    const fullName = rawName.replace(/\\/g, '/')
    cursor = nextCursor

    if (fullName.endsWith('/') || fullName.includes('__MACOSX/')) continue
    const baseName = fullName.split('/').pop() || fullName
    if (baseName.startsWith('._')) continue

    if (sizes.localHeaderOffset + 30 > bytes.byteLength || view.getUint32(sizes.localHeaderOffset, true) !== LOCAL_SIG) {
      warnings.push(`Entrada ignorada (cabeçalho local inválido): ${baseName}`)
      continue
    }
    const localNameLen = view.getUint16(sizes.localHeaderOffset + 26, true)
    const localExtraLen = view.getUint16(sizes.localHeaderOffset + 28, true)
    const dataStart = sizes.localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + sizes.compressedSize
    if (dataStart > bytes.byteLength || dataEnd > bytes.byteLength || dataEnd < dataStart) {
      warnings.push(`Entrada ignorada (dados truncados): ${baseName}`)
      continue
    }

    headers.push({
      fullName,
      baseName,
      method,
      flags,
      expectedCrc,
      compressedSize: sizes.compressedSize,
      uncompressedSize: sizes.uncompressedSize,
      dataStart,
      dataEnd,
    })
  }

  return headers
}

function recoverEntriesFromLocalHeaders(bytes: Uint8Array, view: DataView, warnings: string[]): ParsedEntryHeader[] {
  const headers: ParsedEntryHeader[] = []
  let pos = 0
  while (pos + 30 <= bytes.byteLength) {
    if (view.getUint32(pos, true) !== LOCAL_SIG) {
      pos++
      continue
    }
    const flags = view.getUint16(pos + 6, true)
    const method = view.getUint16(pos + 8, true)
    const expectedCrc = view.getUint32(pos + 14, true)
    const sizes = {
      compressedSize: view.getUint32(pos + 18, true),
      uncompressedSize: view.getUint32(pos + 22, true),
      localHeaderOffset: pos,
    }
    const nameLen = view.getUint16(pos + 26, true)
    const extraLen = view.getUint16(pos + 28, true)
    const nameStart = pos + 30
    const extraStart = nameStart + nameLen
    const dataStart = extraStart + extraLen
    if (dataStart > bytes.byteLength) break

    if (sizes.compressedSize === 0xffffffff || sizes.uncompressedSize === 0xffffffff) {
      parseZip64ExtraField(view, extraStart, extraLen, sizes)
    }

    const rawName = decodeZipText(bytes.subarray(nameStart, nameStart + nameLen), (flags & 0x0800) !== 0)
    const fullName = rawName.replace(/\\/g, '/')
    const baseName = fullName.split('/').pop() || fullName

    // If bit 3 (data descriptor) is set and size is 0, find the next local/central signature as upper bound.
    let compressedSize = sizes.compressedSize
    if ((flags & 0x08) !== 0 && compressedSize === 0) {
      let scan = dataStart
      while (scan + 4 <= bytes.byteLength) {
        const sig = view.getUint32(scan, true)
        if (sig === LOCAL_SIG || sig === CENTRAL_SIG || sig === EOCD_SIG) break
        // Data descriptor signature (optional): PK\x07\x08
        if (sig === 0x08074b50 && scan + 16 <= bytes.byteLength) {
          const ddComp = view.getUint32(scan + 8, true)
          if (ddComp === scan - dataStart) {
            compressedSize = ddComp
            break
          }
        }
        scan++
      }
      if (compressedSize === 0) compressedSize = Math.max(0, scan - dataStart)
    }

    const dataEnd = Math.min(bytes.byteLength, dataStart + compressedSize)
    pos = Math.max(dataEnd, dataStart + 1)

    if (fullName.endsWith('/') || fullName.includes('__MACOSX/') || baseName.startsWith('._')) continue
    if (dataEnd <= dataStart && sizes.uncompressedSize > 0) {
      warnings.push(`Entrada truncada ignorada na recuperação: ${baseName}`)
      continue
    }

    headers.push({
      fullName,
      baseName,
      method,
      flags,
      expectedCrc,
      compressedSize: dataEnd - dataStart,
      uncompressedSize: sizes.uncompressedSize,
      dataStart,
      dataEnd,
    })
  }
  return headers
}

async function extractInternal(
  buffer: ArrayBuffer,
  shouldInclude: (baseName: string, fullPath: string) => boolean,
  depth: number,
): Promise<ZipExtractionReport> {
  const bytes = new Uint8Array(buffer)
  if (bytes.byteLength < 22) throw new Error('Arquivo ZIP vazio ou corrompido.')
  const view = new DataView(buffer)
  const warnings: string[] = []
  let recoveredFromLocalHeaders = false

  const eocdOffset = findEocd(view)
  let headers: ParsedEntryHeader[] | null = null
  if (eocdOffset >= 0) {
    headers = readCentralDirectoryEntries(bytes, view, eocdOffset, warnings)
  } else {
    warnings.push('Assinatura final do ZIP (EOCD) ausente; recuperando arquivos via cabeçalhos locais.')
  }

  if (!headers) {
    recoveredFromLocalHeaders = true
    headers = recoverEntriesFromLocalHeaders(bytes, view, warnings)
    if (!headers.length) {
      throw new Error('Arquivo ZIP inválido, corrompido ou incompleto.')
    }
  }

  const decoder = new TextDecoder('utf-8', { fatal: false })
  const entries: ZipJsonEntry[] = []
  let totalDecompressed = 0
  let skippedCount = 0

  for (const h of headers) {
    const lowBase = h.baseName.toLowerCase()

    // Support nested .zip files inside a wrapper archive (up to MAX_NESTED_DEPTH)
    if (lowBase.endsWith('.zip') && depth < MAX_NESTED_DEPTH) {
      if ((h.flags & 0x01) !== 0) {
        warnings.push(`ZIP interno protegido por senha ignorado: ${h.baseName}`)
        skippedCount++
        continue
      }
      if (h.uncompressedSize > MAX_NESTED_ZIP_BYTES) {
        warnings.push(`ZIP interno grande demais ignorado: ${h.baseName}`)
        skippedCount++
        continue
      }
      try {
        const slice = bytes.subarray(h.dataStart, h.dataEnd)
        let innerBytes: Uint8Array | null = null
        if (h.method === 0) innerBytes = slice
        else if (h.method === 8) innerBytes = await inflateRaw(slice, MAX_NESTED_ZIP_BYTES)
        if (innerBytes && isZipBytes(innerBytes)) {
          const innerBuf = innerBytes.buffer.slice(innerBytes.byteOffset, innerBytes.byteOffset + innerBytes.byteLength) as ArrayBuffer
          const nested = await extractInternal(innerBuf, shouldInclude, depth + 1)
          entries.push(...nested.entries)
          warnings.push(...nested.warnings)
          skippedCount += nested.skippedCount
        }
      } catch {
        warnings.push(`Não foi possível abrir ZIP interno: ${h.baseName}`)
        skippedCount++
      }
      continue
    }

    if (!lowBase.endsWith('.json')) continue
    if (!shouldInclude(h.baseName, h.fullName)) continue

    if ((h.flags & 0x01) !== 0) {
      warnings.push(`Arquivo criptografado ignorado: ${h.baseName}`)
      skippedCount++
      continue
    }
    if (h.uncompressedSize > MAX_JSON_ENTRY_BYTES) {
      warnings.push(`Arquivo muito grande ignorado (${Math.round(h.uncompressedSize / 1048576)} MB): ${h.baseName}`)
      skippedCount++
      continue
    }
    if (totalDecompressed + h.uncompressedSize > MAX_TOTAL_DECOMPRESSED) {
      warnings.push(`Limite de memória atingido ao extrair ${h.baseName}.`)
      skippedCount++
      continue
    }

    const slice = bytes.subarray(h.dataStart, h.dataEnd)
    let raw: Uint8Array
    try {
      if (h.method === 0) {
        raw = slice
      } else if (h.method === 8) {
        raw = await inflateRaw(slice, MAX_JSON_ENTRY_BYTES)
      } else {
        warnings.push(`Método de compressão (${h.method}) não suportado em ${h.baseName}.`)
        skippedCount++
        continue
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'erro de descompactação'
      warnings.push(`Falha ao extrair ${h.baseName}: ${reason}`)
      skippedCount++
      continue
    }

    let crcValid = true
    if (h.expectedCrc !== 0 && !recoveredFromLocalHeaders) {
      const actualCrc = crc32(raw)
      if (actualCrc !== h.expectedCrc) {
        crcValid = false
        warnings.push(`Checksum divergente em ${h.baseName}; tentando ler conteúdo mesmo assim.`)
      }
    }

    totalDecompressed += raw.byteLength
    if (totalDecompressed > MAX_TOTAL_DECOMPRESSED) {
      warnings.push(`Limite total de descompactação atingido após ${h.baseName}.`)
      break
    }

    const text = stripBom(decoder.decode(raw))
    entries.push({
      name: h.fullName,
      baseName: h.baseName,
      text,
      size: raw.byteLength,
      crcValid,
    })
  }

  return {
    entries,
    warnings,
    totalEntries: headers.length,
    skippedCount,
    recoveredFromLocalHeaders,
  }
}

export async function extractJsonFromZipWithReport(
  buffer: ArrayBuffer,
  shouldInclude: (baseName: string, fullPath: string) => boolean = (base) => base.toLowerCase().endsWith('.json'),
): Promise<ZipExtractionReport> {
  return extractInternal(buffer, shouldInclude, 0)
}

export async function extractJsonFromZip(
  buffer: ArrayBuffer,
  shouldInclude: (baseName: string, fullPath: string) => boolean = (base) => base.toLowerCase().endsWith('.json'),
): Promise<ZipJsonEntry[]> {
  const report = await extractInternal(buffer, shouldInclude, 0)
  return report.entries
}
