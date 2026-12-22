import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import Record from './Record'
import { __resetRecordingForTests } from '../../core/recorder/session'
import { __copilotInternal } from '../../core/copilot/store'
import * as authClient from '../../core/auth/client'

beforeEach(() => {
  localStorage.clear()
  __resetRecordingForTests()
  __copilotInternal.reset()
  authClient.__resetAuthForTests()
})

afterEach(() => {
  __resetRecordingForTests()
  __copilotInternal.reset()
  vi.restoreAllMocks()
})

function renderRecord() {
  return render(
    <MemoryRouter initialEntries={['/record']}>
      <Routes>
        <Route path="/record" element={<Record />} />
        <Route path="/meeting/:id" element={<div>회의록 페이지</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

test('실시간 AI 코파일럿 모드 선택 시 미로그인이면 로그인 모달이 열린다', async () => {
  renderRecord()
  await userEvent.click(screen.getByRole('tab', { name: /실시간 AI 코파일럿/ }))
  expect(screen.getByLabelText('대화 모드')).toBeInTheDocument()
  expect(screen.getByLabelText('개입 강도')).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: /녹음 시작/ }))
  expect(screen.getByRole('dialog', { name: '실시간 AI 로그인' })).toBeInTheDocument()
})

test('로그인됐지만 사용 가능 시간이 없으면(canStartLive=false) 업그레이드 모달이 열린다', async () => {
  vi.spyOn(authClient, 'getAuthState').mockReturnValue({
    checked: true,
    loading: false,
    authenticated: true,
    billingEnabled: true,
    googleEnabled: false,
    user: { id: 'u1', email: 'u1@example.com', name: 'Tester', avatarUrl: null },
    entitlement: {
      plan: 'free_trial',
      provider: 'trial',
      status: 'active',
      billingEnabled: true,
      monthlyLimitSec: 0,
      usedThisPeriodSec: 1800,
      topupRemainingSec: 0,
      remainingSec: 0,
      canStartLive: false,
      periodEnd: Date.now() + 86400_000,
      cancelAtPeriodEnd: false,
      hasCustomerPortal: false,
    },
    error: null,
  })

  renderRecord()
  await userEvent.click(screen.getByRole('tab', { name: /실시간 AI 코파일럿/ }))
  expect(screen.getByText('시간 소진')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: /녹음 시작/ }))
  expect(screen.getByRole('dialog', { name: '플랜 업그레이드 및 시간 충전' })).toBeInTheDocument()
})

test('/record?mode=pro로 진입하면 실시간 AI 코파일럿 탭과 옵션이 선택된다', () => {
  render(
    <MemoryRouter initialEntries={['/record?mode=pro']}>
      <Routes>
        <Route path="/record" element={<Record />} />
      </Routes>
    </MemoryRouter>,
  )
  expect(screen.getByRole('tab', { name: /실시간 AI 코파일럿/ })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByLabelText('대화 모드')).toBeInTheDocument()
  expect(screen.getByLabelText('개입 강도')).toBeInTheDocument()
})
