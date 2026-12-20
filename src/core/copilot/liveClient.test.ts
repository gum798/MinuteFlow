import { LiveCopilotClient } from './liveClient'
import { saveSettings } from '../settings'

class FakeWebSocket {
  static OPEN = 1
  readyState = 1
  sent: (string | ArrayBuffer)[] = []
  private handlers = new Map<string, ((ev: { data?: unknown }) => void)[]>()
  url: string
  constructor(url: string) {
    this.url = url
  }
  addEventListener(type: string, cb: (ev: { data?: unknown }) => void) {
    const arr = this.handlers.get(type) ?? []
    arr.push(cb)
    this.handlers.set(type, arr)
  }
  send(data: string | ArrayBuffer) {
    this.sent.push(data)
  }
  close() {
    this.readyState = 3
    this.emit('close', {})
  }
  emit(type: string, ev: { data?: unknown }) {
    for (const cb of this.handlers.get(type) ?? []) cb(ev)
  }
}

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('WebSocket', FakeWebSocket)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

test('LiveCopilotClient는 티켓 발급 후 WS 연결·config 전송·메시지 수신을 처리한다', async () => {
  saveSettings({ copilotApiUrl: 'http://127.0.0.1:8787' })
  let socket!: FakeWebSocket
  const ready = vi.fn()
  const transcript = vi.fn()
  const insight = vi.fn()

  const client = new LiveCopilotClient(
    {
      mode: 'meeting',
      intensity: 'balanced',
      language: 'ko',
      keyterms: ['Polar'],
      fetchFn: vi.fn(async () => new Response(JSON.stringify({ ticket: 'tk-1' }), { status: 200 })) as typeof fetch,
      wsFactory: url => {
        socket = new FakeWebSocket(url)
        return socket as unknown as WebSocket
      },
    },
    {
      onReady: ready,
      onTranscript: transcript,
      onInsightPending: vi.fn(),
      onInsight: insight,
      onUsage: vi.fn(),
      onWarning: vi.fn(),
      onStatus: vi.fn(),
    },
  )

  const connPromise = client.connect()
  await vi.waitFor(() => expect(socket).toBeDefined())
  expect(socket.url).toContain('ws://127.0.0.1:8787/v1/live/session?ticket=tk-1')
  socket.emit('open', {})
  expect(await connPromise).toBe(true)
  expect(JSON.parse(socket.sent[0] as string)).toMatchObject({ type: 'config', mode: 'meeting', keyterms: ['Polar'] })

  socket.emit('message', { data: JSON.stringify({ type: 'ready', sessionId: 's1', mode: 'meeting', intensity: 'balanced', providerMode: 'mock', remainingSec: 3600 }) })
  socket.emit('message', { data: JSON.stringify({ type: 'transcript', text: '테스트', isFinal: true, speechFinal: true, startSec: 0, endSec: 2, speaker: 'SPK1' }) })
  socket.emit('message', {
    data: JSON.stringify({
      type: 'insight',
      insight: { remoteId: 'i1', kind: 'factcheck', timestampSec: 2, verdict: 'verified', title: '확인됨', summary: '요약', sources: [], confidence: 'high' },
    }),
  })

  expect(ready).toHaveBeenCalledWith({ sessionId: 's1', providerMode: 'mock', remainingSec: 3600 })
  expect(transcript).toHaveBeenCalled()
  expect(insight).toHaveBeenCalled()

  client.ask('이 수치 맞아?')
  expect(JSON.parse(socket.sent.at(-1) as string)).toEqual({ type: 'ask', query: '이 수치 맞아?' })
  client.close()
})
