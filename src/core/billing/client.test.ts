import { createCustomerPortal, createPolarCheckout, fetchBillingPlans } from './client'
import { saveSettings } from '../settings'

beforeEach(() => localStorage.clear())

test('API 주소가 비어 있으면 fetchBillingPlans는 네트워크 호출 없이 null 반환', async () => {
  const fetchFn = vi.fn()
  const res = await fetchBillingPlans(fetchFn as typeof fetch)
  expect(res).toBeNull()
  expect(fetchFn).not.toHaveBeenCalled()
})

test('createPolarCheckout은 서버에서 받은 checkoutUrl을 반환한다', async () => {
  saveSettings({ copilotApiUrl: 'http://127.0.0.1:8787' })
  const fetchFn = vi.fn(async () => new Response(JSON.stringify({ checkoutUrl: 'https://sandbox.polar.sh/c/1' }), { status: 200 }))
  const res = await createPolarCheckout('pro', fetchFn as typeof fetch)
  expect(res).toEqual({ ok: true, checkoutUrl: 'https://sandbox.polar.sh/c/1' })
})

test('createCustomerPortal은 portalUrl을 반환하고 실패 시 에러 메시지를 준다', async () => {
  saveSettings({ copilotApiUrl: 'http://127.0.0.1:8787' })
  const okFetch = vi.fn(async () => new Response(JSON.stringify({ portalUrl: 'https://sandbox.polar.sh/p/1' }), { status: 200 }))
  expect(await createCustomerPortal(okFetch as typeof fetch)).toEqual({ ok: true, portalUrl: 'https://sandbox.polar.sh/p/1' })

  const failFetch = vi.fn(async () => new Response(JSON.stringify({ error: '미설정' }), { status: 503 }))
  expect(await createCustomerPortal(failFetch as typeof fetch)).toEqual({ ok: false, error: '미설정' })
})
