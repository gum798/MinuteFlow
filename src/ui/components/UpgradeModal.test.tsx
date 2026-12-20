import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { UpgradeModal } from './UpgradeModal'

const fetchPlansMock = vi.fn()
const createCheckoutMock = vi.fn()
const createPortalMock = vi.fn()

vi.mock('../../core/billing/client', async () => {
  const actual = await vi.importActual<typeof import('../../core/billing/client')>('../../core/billing/client')
  return {
    ...actual,
    fetchBillingPlans: () => fetchPlansMock(),
    createPolarCheckout: (plan: string) => createCheckoutMock(plan),
    createCustomerPortal: () => createPortalMock(),
  }
})

beforeEach(() => {
  vi.clearAllMocks()
  fetchPlansMock.mockResolvedValue({
    billingEnabled: true,
    polarConfigured: true,
    polarEnv: 'sandbox',
    plans: [
      { key: 'pro', name: 'Pro 월 구독', kind: 'subscription', priceUsd: 12, intervalLabel: '월', seconds: 43200, description: '월 12시간', available: true },
      { key: 'topup_5h', name: '+5시간 충전 팩', kind: 'topup', priceUsd: 6, intervalLabel: '1회', seconds: 18000, description: '5시간 추가', available: true },
    ],
  })
})

test('Pro 구독하기 클릭 시 Polar 체크아웃 URL로 이동한다', async () => {
  createCheckoutMock.mockResolvedValue({ ok: true, checkoutUrl: 'https://sandbox.polar.sh/checkout/abc' })
  const onNavigate = vi.fn()

  render(<UpgradeModal open hasCustomerPortal onClose={vi.fn()} onNavigate={onNavigate} />)
  await waitFor(() => expect(screen.getByRole('button', { name: 'Pro 구독하기' })).toBeEnabled())
  await userEvent.click(screen.getByRole('button', { name: 'Pro 구독하기' }))

  await waitFor(() => expect(createCheckoutMock).toHaveBeenCalledWith('pro'))
  expect(onNavigate).toHaveBeenCalledWith('https://sandbox.polar.sh/checkout/abc')
})

test('구독·영수증 관리 버튼 클릭 시 고객 포털 URL로 이동한다', async () => {
  createPortalMock.mockResolvedValue({ ok: true, portalUrl: 'https://sandbox.polar.sh/portal/xyz' })
  const onNavigate = vi.fn()

  render(<UpgradeModal open hasCustomerPortal onClose={vi.fn()} onNavigate={onNavigate} />)
  await userEvent.click(screen.getByRole('button', { name: /구독·영수증 관리/ }))

  await waitFor(() => expect(createPortalMock).toHaveBeenCalled())
  expect(onNavigate).toHaveBeenCalledWith('https://sandbox.polar.sh/portal/xyz')
})
