import { describe, expect, test } from 'vitest'
import { signPolarWebhook, verifyPolarWebhookSignature } from './webhookVerify'

const RAW_BODY = JSON.stringify({ type: 'order.paid', data: { id: 'ord_1' } })
const STANDARD_SECRET = `whsec_${btoa('0123456789abcdef0123456789abcdef')}`
const LEGACY_SECRET = 'polar_whs_legacy_plain_secret_value'

describe('verifyPolarWebhookSignature', () => {
  test('Standard Webhooks(whsec_ Base64) 서명을 검증한다', async () => {
    const now = 1_760_000_000
    const headers = await signPolarWebhook('wh_1', now, RAW_BODY, STANDARD_SECRET, 'standard')
    const res = await verifyPolarWebhookSignature(RAW_BODY, headers, STANDARD_SECRET, now + 10)
    expect(res).toEqual({ ok: true, webhookId: 'wh_1' })
  })

  test('레거시 Polar(raw UTF-8) 서명도 이중 키 폴백으로 검증한다', async () => {
    const now = 1_760_000_000
    const headers = await signPolarWebhook('wh_2', now, RAW_BODY, LEGACY_SECRET, 'legacy')
    const res = await verifyPolarWebhookSignature(RAW_BODY, headers, LEGACY_SECRET, now + 5)
    expect(res).toEqual({ ok: true, webhookId: 'wh_2' })
  })

  test('본문 변조 시 signature_mismatch로 거부한다', async () => {
    const now = 1_760_000_000
    const headers = await signPolarWebhook('wh_3', now, RAW_BODY, STANDARD_SECRET, 'standard')
    const tampered = RAW_BODY.replace('ord_1', 'ord_999')
    const res = await verifyPolarWebhookSignature(tampered, headers, STANDARD_SECRET, now)
    expect(res.ok).toBe(false)
    expect(res.reason).toBe('signature_mismatch')
  })

  test('허용 오차(±300초) 밖 타임스탬프는 거부한다', async () => {
    const now = 1_760_000_000
    const headers = await signPolarWebhook('wh_4', now - 600, RAW_BODY, STANDARD_SECRET, 'standard')
    const res = await verifyPolarWebhookSignature(RAW_BODY, headers, STANDARD_SECRET, now)
    expect(res.ok).toBe(false)
    expect(res.reason).toBe('timestamp_out_of_range')
  })

  test('필수 헤더 누락 시 missing_headers를 반환한다', async () => {
    const res = await verifyPolarWebhookSignature(RAW_BODY, {}, STANDARD_SECRET)
    expect(res.ok).toBe(false)
    expect(res.reason).toBe('missing_headers')
  })
})
