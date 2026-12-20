import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { db } from '../../core/store/db'
import { createMeeting, finishMeeting, appendSegment } from '../../core/store/meetings'
import { addInsight } from '../../core/store/insights'
import MeetingPage from './Meeting'
import { UndoToastProvider } from '../UndoToast'

beforeEach(async () => {
  localStorage.clear()
  await Promise.all([db.meetings.clear(), db.audioChunks.clear(), db.transcriptSegments.clear(), db.summaries.clear(), db.liveInsights.clear()])
})

test('live-cloud 배지와 실시간 팩트체크/도움 정보 카드를 표시한다', async () => {
  const m = await createMeeting()
  await appendSegment({ meetingId: m.id, startSec: 0, endSec: 4, text: '마진이 120% 남습니다', source: 'live-cloud', isFinal: true, speaker: 'SPK1' })
  await addInsight({
    meetingId: m.id,
    remoteId: 'fc-1',
    timestampSec: 4,
    kind: 'factcheck',
    verdict: 'false',
    title: '수치 재확인 필요',
    body: '일반 마진 범위를 초과합니다.',
    sources: [{ title: 'Example', url: 'https://example.com', domain: 'example.com' }],
    createdAt: Date.now(),
  })
  await finishMeeting(m.id, 60)

  render(
    <UndoToastProvider>
      <MemoryRouter initialEntries={[`/meeting/${m.id}`]}>
        <Routes>
          <Route path="/meeting/:id" element={<MeetingPage />} />
        </Routes>
      </MemoryRouter>
    </UndoToastProvider>,
  )

  await waitFor(() => expect(screen.getByText('실시간 AI 전사')).toBeInTheDocument())
  expect(screen.getByText('실시간 팩트체크 · 도움 정보')).toBeInTheDocument()
  expect(screen.getByText('수치 재확인 필요')).toBeInTheDocument()
  expect(screen.getByText(/팩트체크 · 오류 가능/)).toBeInTheDocument()
})
