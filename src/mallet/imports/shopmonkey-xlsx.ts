import { inflateRawSync } from 'node:zlib'

const expandedLimit = 2 * 1024 * 1024
const centralEndSignature = 0x06054b50

function ordinaryExtraFields(view: DataView, start: number, length: number) {
  const end = start + length
  while (start < end) {
    if (start + 4 > end || view.getUint16(start, true) === 1) return false
    start += 4 + view.getUint16(start + 2, true)
  }
  return start === end
}

/** Check the small, single-disk workbook archive before SheetJS opens it. */
export function checkShopmonkeyXlsx(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = bytes.length - 4
  while (end >= 0 && view.getUint32(end, true) !== centralEndSignature) end--
  const invalid = () => { throw new Error('Invalid Excel archive') }
  if (end < 0 || end + 22 > bytes.length || view.getUint32(end + 4, true) ||
      end + 22 + view.getUint16(end + 20, true) !== bytes.length) invalid()
  const count = view.getUint16(end + 10, true)
  const directory = view.getUint32(end + 16, true)
  if (!count || count > 100 || view.getUint16(end + 8, true) !== count ||
      directory + view.getUint32(end + 12, true) !== end) invalid()

  let total = 0
  let cursor = directory
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50) invalid()
    const packed = view.getUint32(cursor + 20, true)
    const size = view.getUint32(cursor + 24, true)
    const extra = cursor + 46 + view.getUint16(cursor + 28, true)
    const extraSize = view.getUint16(cursor + 30, true)
    const local = view.getUint32(cursor + 42, true)
    cursor = extra + extraSize + view.getUint16(cursor + 32, true)
    total += size
    if (total > expandedLimit || cursor > end || !ordinaryExtraFields(view, extra, extraSize) ||
        local + 30 > directory || view.getUint32(local, true) !== 0x04034b50) invalid()

    const method = view.getUint16(local + 8, true)
    const localExtra = local + 30 + view.getUint16(local + 26, true)
    const localExtraSize = view.getUint16(local + 28, true)
    const content = localExtra + localExtraSize
    const localPacked = view.getUint32(local + 18, true)
    const localSize = view.getUint32(local + 22, true)
    if (content + packed > directory || !ordinaryExtraFields(view, localExtra, localExtraSize) ||
        (localPacked && localPacked !== packed) || (localSize && localSize !== size)) invalid()
    if (method === 0 && localPacked === packed && packed === size) continue
    // Bound real inflation even if the archive understates its expanded size.
    if (method !== 8 || inflateRawSync(bytes.subarray(content, content + packed), {
      maxOutputLength: size || 1,
    }).length !== size) invalid()
  }
  if (cursor !== end) invalid()
}
