import { db } from './db'
import { createMeeting, deleteMeeting } from './meetings'
import {
  addInsight,
  upsertInsightByRemoteId,
  getInsights,
  getGroupInsights,
  togglePinInsight,
  dismissInsight,
} from './insights'

beforeEach(async () => {
  await Promise.all([db.meetings.clear(), db.liveInsights.clear(), db.audioChunks.clear(), db.transcriptSegments.clear(), db.summaries.clear()])
})

test('인사이트 저장·조회·고정·숨김이 동작한다', async () => {
  const m = await createMeeting()
  const id = await addInsight({
    meetingId: m.id,
    remoteId: 'r1',
    timestampSec: 12,
    kind: 'factcheck',
    verdict: 'verified',
    title: '사실 확인',
    body: '출처와 일치',
    sources: [{ title: 'Src', url: 'https://example.com', domain: 'example.com' }],
    createdAt: Date.now(),
  })

  await togglePinInsight(id, true)
  let rows = await getInsights(m.id)
  expect(rows).toHaveLength(1)
  expect(rows[0].pinned).toBe(true)

  await dismissInsight(id, true)
  rows = await getInsights(m.id)
  expect(rows[0].dismissed).toBe(true)
})

test('upsertInsightByRemoteId는 동일 remoteId를 중복 생성하지 않고 갱신한다', async () => {
  const m = await createMeeting()
  await upsertInsightByRemoteId({
    meetingId: m.id,
    remoteId: 'dup-1',
    timestampSec: 5,
    kind: 'term',
    title: '초안',
    body: '1차 내용',
    sources: [],
    createdAt: 1,
  })
  await upsertInsightByRemoteId({
    meetingId: m.id,
    remoteId: 'dup-1',
    timestampSec: 5,
    kind: 'term',
    title: '갱신됨',
    body: '2차 내용',
    sources: [],
    createdAt: 2,
  })
  const rows = await getInsights(m.id)
  expect(rows).toHaveLength(1)
  expect(rows[0].title).toBe('갱신됨')
})

test('getGroupInsights는 부 누적 offset을 timestampSec에 더하고 deleteMeeting이 함께 정리한다', async () => {
  const p1 = await createMeeting('ko', { groupId: 'g1', partIndex: 1 })
  const p2 = await createMeeting('ko', { groupId: 'g1', partIndex: 2 })
  p1.durationSec = 100
  p2.durationSec = 50
  await addInsight({ meetingId: p1.id, timestampSec: 10, kind: 'term', title: 'A', body: 'a', sources: [], createdAt: 1 })
  await addInsight({ meetingId: p2.id, timestampSec: 20, kind: 'info', title: 'B', body: 'b', sources: [], createdAt: 2 })

  const groupRows = await getGroupInsights([p1, p2])
  expect(groupRows.map(r => r.timestampSec)).toEqual([10, 120])

  await deleteMeeting(p1.id)
  expect(await getInsights(p1.id)).toHaveLength(0)
})
