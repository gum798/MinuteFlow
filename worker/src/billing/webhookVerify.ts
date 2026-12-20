// Standard Webhooks + Polar 레거시 이중 키 전략 WebCrypto HMAC-SHA256 검증기.

const encoder = new TextEncoder()
const MAX_CLOCK_SKEW_SEC = 300 // ±5분

function getHeader(headers: Headers | Record<string, string>, name: string): string {
  if (headers instanceof Headers) {
    return headers.get(name) ?? headers.get(name.toLowerCase()) ?? ''
  }
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v
  }
  return ''
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

function base64ToBytes(input: string): Uint8Array | null {
  try {
    const clean = input.trim()
    if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null
    const binary = atob(clean)
    const out = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

async function computeHmacSha256(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(message))
  return new Uint8Array(sig)
}

function candidateSecretKeys(secret: string): Uint8Array[] {
  const keys: Uint8Array[] = []
  const stripped = secret.startsWith('whsec_')
    ? secret.slice(6)
    : secret.startsWith('polar_whs_')
      ? secret.slice(10)
      : secret

  // 후보 1: Standard Webhooks 규격 (접두어 제거 후 Base64 디코딩)
  const decoded = base64ToBytes(stripped)
  if (decoded && decoded.length > 0) {
    keys.push(decoded)
  }

  // 후보 2: 레거시 Polar 규격 (전체 시크릿 문자열의 raw UTF-8 바이트)
  keys.push(encoder.encode(secret))
  return keys
}

export interface VerifyWebhookResult {
  ok: boolean
  webhookId?: string
  reason?: string
}

export async function verifyPolarWebhookSignature(
  rawBody: string,
  headers: Headers | Record<string, string>,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<VerifyWebhookResult> {
  if (!secret.trim()) return { ok: false, reason: 'missing_secret' }

  const webhookId = getHeader(headers, 'webhook-id').trim()
  const webhookTimestamp = getHeader(headers, 'webhook-timestamp').trim()
  const webhookSignature = getHeader(headers, 'webhook-signature').trim()

  if (!webhookId || !webhookTimestamp || !webhookSignature) {
    return { ok: false, reason: 'missing_headers' }
  }

  const ts = Number(webhookTimestamp)
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > MAX_CLOCK_SKEW_SEC) {
    return { ok: false, reason: 'timestamp_out_of_range' }
  }

  const providedSigs: Uint8Array[] = []
  for (const part of webhookSignature.split(/\s+/)) {
    const [version, b64] = part.split(',', 2)
    if (version !== 'v1' || !b64) continue
    const sigBytes = base64ToBytes(b64)
    if (sigBytes) providedSigs.push(sigBytes)
  }
  if (providedSigs.length === 0) {
    return { ok: false, reason: 'no_v1_signature' }
  }

  const signedContent = `${webhookId}.${webhookTimestamp}.${rawBody}`
  for (const keyBytes of candidateSecretKeys(secret)) {
    const expected = await computeHmacSha256(keyBytes, signedContent)
    for (const candidate of providedSigs) {
      if (timingSafeEqual(expected, candidate)) {
        return { ok: true, webhookId }
      }
    }
  }

  return { ok: false, reason: 'signature_mismatch' }
}

/**
 * 단위 테스트용 Polar 웹훅 서명 생성 헬퍼.
 */
export async function signPolarWebhook(
  webhookId: string,
  timestampSec: number,
  rawBody: string,
  secret: string,
  mode: 'standard' | 'legacy' = 'standard',
): Promise<Record<string, string>> {
  let keyBytes: Uint8Array
  if (mode === 'standard') {
    const stripped = secret.startsWith('whsec_')
      ? secret.slice(6)
      : secret.startsWith('polar_whs_')
        ? secret.slice(10)
        : secret
    const decoded = base64ToBytes(stripped)
    if (!decoded) throw new Error('standard 모드는 유효한 Base64 시크릿이 필요합니다.')
    keyBytes = decoded
  } else {
    keyBytes = encoder.encode(secret)
  }
  const tsStr = String(timestampSec)
  const mac = await computeHmacSha256(keyBytes, `${webhookId}.${tsStr}.${rawBody}`)
  return {
    'webhook-id': webhookId,
    'webhook-timestamp': tsStr,
    'webhook-signature': `v1,${bytesToBase64(mac)}`,
  }
}
