import { DurableObject } from 'cloudflare:workers'
import { getAuthSecret, isBillingEnabled, isMockProviders, type Env } from '../env'
import { verifyJwt } from '../auth/jwt'
import { recordSessionUsage } from '../entitlements/service'
import { GeminiAiProvider, MockAiProvider, type AiProvider } from '../copilot/geminiClient'
import { CopilotEngine } from '../copilot/engine'
import type { ClientWsMsg, CopilotIntensity, CopilotMode, ServerWsMsg } from '../copilot/types'
import { buildDeepgramUrl, parseDeepgramMessage } from '../stt/deepgram'

const USAGE_FLUSH_INTERVAL_MS = 60_000
const KEEPALIVE_INTERVAL_MS = 8_000

export class CopilotSessionDO extends DurableObject<Env> {
  private clientWs: WebSocket | null = null
  private deepgramWs: WebSocket | null = null
  private engine: CopilotEngine | null = null
  private userId = ''
  private sessionId = ''
  private mode: CopilotMode = 'meeting'
  private intensity: CopilotIntensity = 'balanced'
  private language = 'ko'
  private keyterms: string[] = []
  private remainingSec = 0
  private lastBilledAtMs = 0
  private mockMode = false
  private closed = false
  private usageTimer: ReturnType<typeof setInterval> | null = null
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null
  private mockChunkCount = 0

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected Upgrade: websocket', { status: 426 })
    }
    const url = new URL(request.url)
    const ticket = url.searchParams.get('ticket') ?? ''
    const claims = await verifyJwt(ticket, getAuthSecret(this.env))
    if (!claims || claims.typ !== 'live_ticket' || !claims.sid) {
      return new Response('Invalid or expired live ticket', { status: 401 })
    }

    const modeParam = url.searchParams.get('mode')
    if (modeParam && ['meeting', 'sales', 'interview', 'lecture', 'general'].includes(modeParam)) {
      this.mode = modeParam as CopilotMode
    }
    const intensityParam = url.searchParams.get('intensity')
    if (intensityParam && ['quiet', 'balanced', 'active'].includes(intensityParam)) {
      this.intensity = intensityParam as CopilotIntensity
    }
    this.language = url.searchParams.get('language') ?? 'ko'

    this.userId = claims.sub
    this.sessionId = String(claims.sid)
    this.mockMode = isMockProviders(this.env)
    this.closed = false

    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    // 주의: 아웃바운드 Deepgram WebSocket과 Hibernation API는 함께 사용할 수 없으므로
    // 반드시 표준 server.accept() + addEventListener를 사용한다.
    server.accept()
    this.clientWs = server

    const now = Date.now()
    this.lastBilledAtMs = now
    await this.env.DB
      .prepare(
        `INSERT OR IGNORE INTO live_sessions (id, user_id, mode, status, billed_seconds, started_at)
         VALUES (?, ?, ?, 'active', 0, ?)`,
      )
      .bind(this.sessionId, this.userId, this.mode, now)
      .run()

    const initial = await recordSessionUsage(
      this.env.DB,
      this.userId,
      this.sessionId,
      0,
      now,
      isBillingEnabled(this.env),
    )
    this.remainingSec = initial.remainingSec

    const aiProvider: AiProvider =
      this.mockMode || !this.env.GEMINI_API_KEY
        ? new MockAiProvider()
        : new GeminiAiProvider(this.env.GEMINI_API_KEY)

    this.engine = new CopilotEngine(
      aiProvider,
      {
        onPending: (pendingId, kind, label, timestampSec) => {
          this.send({ type: 'insight_pending', pendingId, kind, label, timestampSec })
        },
        onInsight: insight => {
          this.send({ type: 'insight', insight })
        },
      },
      { mode: this.mode, intensity: this.intensity },
    )

    server.addEventListener('message', ev => {
      void this.onClientMessage(ev.data)
    })
    server.addEventListener('close', () => {
      void this.shutdown('client_close')
    })
    server.addEventListener('error', () => {
      void this.shutdown('client_error')
    })

    if (!this.mockMode) {
      await this.connectDeepgram()
    }

    this.usageTimer = setInterval(() => {
      void this.flushUsageTick()
    }, USAGE_FLUSH_INTERVAL_MS)

    this.send({
      type: 'ready',
      sessionId: this.sessionId,
      mode: this.mode,
      intensity: this.intensity,
      providerMode: this.mockMode ? 'mock' : 'live',
      remainingSec: this.remainingSec,
    })

    return new Response(null, { status: 101, webSocket: client })
  }

  private send(msg: ServerWsMsg): void {
    if (!this.clientWs || this.clientWs.readyState !== 1) return
    try {
      this.clientWs.send(JSON.stringify(msg))
    } catch {
      // ignore send failures on closing socket
    }
  }

  private async connectDeepgram(): Promise<void> {
    if (this.closed || !this.env.DEEPGRAM_API_KEY) return
    try {
      const wsUrl = buildDeepgramUrl({ language: this.language, keyterms: this.keyterms })
      const httpUrl = wsUrl.replace(/^wss:\/\//, 'https://')
      const res = await fetch(httpUrl, {
        headers: {
          Upgrade: 'websocket',
          Authorization: `Token ${this.env.DEEPGRAM_API_KEY}`,
        },
      })
      const dg = res.webSocket
      if (!dg) {
        this.send({ type: 'warning', code: 'stt_error', message: '실시간 STT 연결에 실패했습니다. 로컬 녹음은 계속됩니다.' })
        return
      }
      dg.accept()
      this.deepgramWs = dg

      dg.addEventListener('message', ev => {
        if (typeof ev.data !== 'string') return
        const parsed = parseDeepgramMessage(ev.data)
        if (!parsed || parsed.kind !== 'transcript') return
        this.send({
          type: 'transcript',
          text: parsed.text,
          isFinal: parsed.isFinal,
          speechFinal: parsed.speechFinal,
          startSec: parsed.startSec,
          endSec: parsed.endSec,
          speaker: parsed.speaker,
        })
        if (parsed.isFinal && this.engine) {
          void this.engine.onFinalUtterance({
            text: parsed.text,
            speaker: parsed.speaker,
            startSec: parsed.startSec,
            endSec: parsed.endSec,
          })
        }
      })

      dg.addEventListener('close', () => {
        this.deepgramWs = null
        if (!this.closed) {
          this.send({ type: 'warning', code: 'stt_closed', message: '실시간 STT 연결이 종료되었습니다.' })
        }
      })

      dg.addEventListener('error', () => {
        this.send({ type: 'warning', code: 'stt_error', message: '실시간 STT 오류가 발생했습니다.' })
      })

      if (this.keepAliveTimer) clearInterval(this.keepAliveTimer)
      this.keepAliveTimer = setInterval(() => {
        if (this.deepgramWs && this.deepgramWs.readyState === 1) {
          try {
            this.deepgramWs.send(JSON.stringify({ type: 'KeepAlive' }))
          } catch {
            // ignore
          }
        }
      }, KEEPALIVE_INTERVAL_MS)
    } catch {
      this.send({ type: 'warning', code: 'stt_error', message: '실시간 STT 연결 중 오류가 발생했습니다.' })
    }
  }

  private async onClientMessage(data: unknown): Promise<void> {
    if (this.closed) return
    if (typeof data === 'string') {
      let msg: ClientWsMsg
      try {
        msg = JSON.parse(data) as ClientWsMsg
      } catch {
        return
      }
      if (msg.type === 'config') {
        this.mode = msg.mode
        this.intensity = msg.intensity
        this.language = msg.language
        this.keyterms = msg.keyterms ?? []
        this.engine?.updateConfig({ mode: this.mode, intensity: this.intensity })
        return
      }
      if (msg.type === 'ask') {
        if (this.engine) await this.engine.handleManualAsk(msg.query)
        return
      }
      if (msg.type === 'mock_utterance' && this.mockMode) {
        const startSec = msg.startSec ?? this.mockChunkCount * 5
        const endSec = msg.endSec ?? startSec + 4
        this.mockChunkCount++
        const speaker = msg.speaker ?? (this.mockChunkCount % 2 === 1 ? 'SPK1' : 'SPK2')
        this.send({
          type: 'transcript',
          text: msg.text,
          isFinal: true,
          speechFinal: true,
          startSec,
          endSec,
          speaker,
        })
        if (this.engine) {
          await this.engine.onFinalUtterance(
            { text: msg.text, speaker, startSec, endSec },
            { force: true },
          )
        }
        return
      }
      if (msg.type === 'stop') {
        await this.shutdown('client_stop')
        return
      }
      return
    }

    // Binary frame: 16kHz Int16 mono PCM
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      if (this.deepgramWs && this.deepgramWs.readyState === 1) {
        this.deepgramWs.send(data)
      }
    }
  }

  private async flushUsageTick(): Promise<void> {
    if (this.closed) return
    const now = Date.now()
    const deltaSec = Math.max(0, Math.floor((now - this.lastBilledAtMs) / 1000))
    if (deltaSec <= 0) return
    this.lastBilledAtMs = now
    try {
      const updated = await recordSessionUsage(
        this.env.DB,
        this.userId,
        this.sessionId,
        deltaSec,
        now,
        isBillingEnabled(this.env),
      )
      this.remainingSec = updated.remainingSec
      this.send({ type: 'usage', billedSec: updated.billedSec, remainingSec: updated.remainingSec })
      if (updated.remainingSec <= 0) {
        this.send({
          type: 'warning',
          code: 'quota_exceeded',
          message: '이번 달 실시간 AI 사용 시간을 모두 사용했습니다. 로컬 녹음은 계속 저장됩니다.',
        })
        await this.shutdown('quota_exceeded')
      }
    } catch {
      // 사용량 기록 실패가 세션을 즉시 끊지 않게 보호
    }
  }

  private async shutdown(reason: string): Promise<void> {
    if (this.closed) return
    this.closed = true
    if (this.usageTimer) {
      clearInterval(this.usageTimer)
      this.usageTimer = null
    }
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer)
      this.keepAliveTimer = null
    }

    const now = Date.now()
    const deltaSec = Math.max(0, Math.floor((now - this.lastBilledAtMs) / 1000))
    this.lastBilledAtMs = now
    try {
      if (deltaSec > 0) {
        await recordSessionUsage(
          this.env.DB,
          this.userId,
          this.sessionId,
          deltaSec,
          now,
          isBillingEnabled(this.env),
        )
      }
      await this.env.DB
        .prepare('UPDATE live_sessions SET status = ?, ended_at = ? WHERE id = ?')
        .bind(reason === 'quota_exceeded' ? 'quota_exceeded' : 'done', now, this.sessionId)
        .run()
    } catch {
      // ignore D1 close errors
    }

    if (this.deepgramWs) {
      try {
        if (this.deepgramWs.readyState === 1) {
          this.deepgramWs.send(JSON.stringify({ type: 'CloseStream' }))
        }
        this.deepgramWs.close(1000, reason)
      } catch {
        // ignore
      }
      this.deepgramWs = null
    }
    if (this.clientWs) {
      try {
        this.clientWs.close(1000, reason)
      } catch {
        // ignore
      }
      this.clientWs = null
    }
  }
}
