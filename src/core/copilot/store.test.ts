import { __copilotInternal, askCopilot, getCopilotState, pinLiveInsight, dismissLiveInsight } from './store'

vi.mock('../store/insights', () => ({
  togglePinInsight: vi.fn(async () => {}),
  dismissInsight: vi.fn(async () => {}),
}))

beforeEach(() => __copilotInternal.reset())

test('코파일럿 스토어는 pending → insight 전환·고정·숨김·수동 질문을 처리한다', async () => {
  const ask = vi.fn()
  __copilotInternal.start({
    mode: 'meeting',
    intensity: 'balanced',
    hasTabAudio: false,
    driver: { ask, sendConfig: vi.fn(), sendMockUtterance: vi.fn() },
  })

  __copilotInternal.addPending({ pendingId: 'p1', kind: 'factcheck', label: '수치 확인', timestampSec: 10 })
  expect(getCopilotState().pending).toHaveLength(1)

  __copilotInternal.addInsight({
    id: 101,
    remoteId: 'p1',
    meetingId: 'm1',
    timestampSec: 10,
    kind: 'factcheck',
    verdict: 'verified',
    title: '일치함',
    body: '근거 확인',
    sources: [],
    createdAt: Date.now(),
  })
  expect(getCopilotState().pending).toHaveLength(0)
  expect(getCopilotState().insights).toHaveLength(1)

  await pinLiveInsight(101)
  expect(getCopilotState().insights[0].pinned).toBe(true)

  askCopilot('Polar 수수료는?')
  expect(ask).toHaveBeenCalledWith('Polar 수수료는?')

  await dismissLiveInsight(101)
  expect(getCopilotState().insights).toHaveLength(0)
})
