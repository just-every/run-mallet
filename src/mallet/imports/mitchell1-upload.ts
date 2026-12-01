import { Buffer } from 'node:buffer'
import { mitchellFormat, mitchellLimits } from './mitchell1.ts'
import { reject, type MoveInInput } from './types.ts'

export async function mitchellUpload(
  request: Request, read: (request: Request, limit: number) => Promise<Uint8Array<ArrayBuffer>>,
): Promise<Extract<MoveInInput, { format: typeof mitchellFormat }>> {
  const contentType = request.headers.get('content-type') ?? ''
  if (!contentType.startsWith('multipart/form-data;'))
    reject('IMPORT_CSV_UPLOAD', 'Upload the original Followup.csv file.', 415)
  const body = await read(request, mitchellLimits.bytes + 8 * 1024)
  let fields: FormData
  try {
    fields = await new Response(body, { headers: { 'content-type': contentType } }).formData()
  } catch {
    reject('IMPORT_CSV_UPLOAD', 'The upload could not be read. Choose Followup.csv again.', 400)
  }
  const file = fields.get('followup')
  if (!file || typeof file === 'string' || !file.size || file.size > mitchellLimits.bytes)
    reject('IMPORT_CSV_SIZE', 'Choose a Followup.csv file up to 128 KiB.', 400)
  return { format: mitchellFormat, csvBase64: Buffer.from(await file.arrayBuffer()).toString('base64') }
}
