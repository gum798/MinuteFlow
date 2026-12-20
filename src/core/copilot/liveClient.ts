import type { CopilotIntensity, CopilotMode, FactVerdict, InsightKind, InsightSource } from '../types'
import { getApiBaseUrl, getAuthHeaders } from '../auth/client'

export interface RemoteInsightPayload {
  remoteId: string
  kind: InsightKind
  timestampSec: number
  claim?: string
  verdict?: FactVerdict
  title: string
  summary: string
  sources: InsightSource[]
  confidence: 'high' | 'medium' | 'low'
}

export type ServerWsMsg =
  | { type: 'ready'; sessionId: string; mode: CopilotMode; intensity: CopilotIntensity; providerMode: 'live' | 'mock'; remainingSec: number }
  | { type: 'transcript'; text: string; isFinal: boolean; speechFinal: boolean; startSec: number; endSec: number; speaker?: string }
  | { type: 'insight_pending'; pendingId: string; kind: InsightKind; label: string; timestampSec: number }
  | { type: 'insight'; insight: RemoteInsightPayload }
  | { type: 'usage'; billedSec: number; remainingSec: number }
  | { type: 'warning'; code: string; message: string }
  | { type: 'error'; message: string }

export interface LiveCopilotCallbacks {
  onReady(info: { sessionId: string; providerMode: 'live' | 'mock'; remainingSec: number }): void
  onTranscript(msg: Extract<ServerWsMsg, { type: 'transcript' }>): void
  onInsightPending(msg: Extract<ServerWsMsg, { type: 'insight_pending' }>): void
  onInsight(insight: RemoteInsightPayload): void
  onUsage(msg: { billedSec: number; remainingSec: number }): void
  onWarning(msg: { code: string; message: string }): void
  onStatus(status: 'connecting' | 'live' | 'reconnecting' | 'fallback' | 'closed', message?: string): void
}

export interface LiveCopilotConnectOpts {
  mode: CopilotMode
  intensity: CopilotIntensity
  language: string
  keyterms: string[]
  fetchFn?: typeof fetch
  wsFactory?: (url: string) => WebSocket
}

function toWsBase(httpBase: string): string {
  if (httpBase.startsWith('https://')) return httpBase.replace(/^https:\/\//, 'wss://')
  if (httpBase.startsWith('http://')) return httpBase.replace(/^http:\/\//, 'ws://')
  return httpBase
}

export class LiveCopilotClient {
  private ws: WebSocket | null = null
  private stopped = false
  private reconnectAttempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private opts: LiveCopilotConnectOpts
  private callbacks: LiveCopilotCallbacks

  constructor(opts: LiveCopilotConnectOpts, callbacks: LiveCopilotCallbacks) {
    this.opts = opts
    this.callbacks = callbacks
  }

  async connect(): Promise<boolean> {
    this.stopped = false
    this.callbacks.onStatus(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting')

    const base = getApiBaseUrl()
    if (!base) {
      this.callbacks.onStatus('fallback', '실시간 AI 서버 주소가 설정되지 않아 로컬 녹음으로 전환합니다.')
      return false
    }

    const fetchFn = this.opts.fetchFn ?? fetch
    let ticket = ''
    try {
      const res = await fetchFn(`${base}/v1/live/ticket`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        this.callbacks.onStatus('fallback', data.error ?? `실시간 AI 연결 불가 (${res.status})`)
        return false
      }
      const data = (await res.json()) as { ticket?: string }
      ticket = data.ticket ?? ''
      if (!ticket) {
        this.callbacks.onStatus('fallback', '실시간 AI 티켓을 발급받지 못했습니다.')
        return false
      }
    } catch {
      this.callbacks.onStatus('fallback', '실시간 AI 서버에 연결하지 못해 로컬 녹음으로 계속합니다.')
      return false
    }

    const qs = new URLSearchParams({
      ticket,
      mode: this.opts.mode,
      intensity: this.opts.intensity,
      language: this.opts.language,
    })
    const wsUrl = `${toWsBase(base)}/v1/live/session?${qs.toString()}`

    return new Promise<boolean>(resolve => {
      let settled = false
      const ws = this.opts.wsFactory ? this.opts.wsFactory(wsUrl) : new WebSocket(wsUrl)
      this.ws = ws

      ws.addEventListener('open', () => {
        this.reconnectAttempt = 0
        ws.send(JSON.stringify({
          type: 'config',
          mode: this.opts.mode,
          intensity: this.opts.intensity,
          language: this.opts.language,
          keyterms: this.opts.keyterms,
        }))
        if (!settled) {
          settled = true
          resolve(true)
        }
      })

      ws.addEventListener('message', ev => {
        if (typeof ev.data !== 'string') return
        let msg: ServerWsMsg
        try {
          msg = JSON.parse(ev.data) as ServerWsMsg
        } catch {
          return
        }
        switch (msg.type) {
          case 'ready':
            this.callbacks.onStatus('live')
            this.callbacks.onReady({
              sessionId: msg.sessionId,
              providerMode: msg.providerMode,
              remainingSec: msg.remainingSec,
            })
            break
          case 'transcript':
            this.callbacks.onTranscript(msg)
            break
          case 'insight_pending':
            this.callbacks.onInsightPending(msg)
            break
          case 'insight':
            this.callbacks.onInsight(msg.insight)
            break
          case 'usage':
            this.callbacks.onUsage({ billedSec: msg.billedSec, remainingSec: msg.remainingSec })
            break
          case 'warning':
            this.callbacks.onWarning({ code: msg.code, message: msg.message })
            if (msg.code === 'quota_exceeded') {
              this.stopped = true
              this.callbacks.onStatus('fallback', msg.message)
            }
            break
          case 'error':
            this.callbacks.onWarning({ code: 'error', message: msg.message })
            break
        }
      })

      ws.addEventListener('close', () => {
        this.ws = null
        if (!settled) {
          settled = true
          resolve(false)
        }
        if (this.stopped) {
          this.callbacks.onStatus('closed')
          return
        }
        this.scheduleReconnect()
      })

      ws.addEventListener('error', () => {
        if (!settled) {
          settled = true
          resolve(false)
        }
      })
    })
  }

  private scheduleReconnect(): void {
    if (this.reconnectAttempt >= 4) {
      this.callbacks.onStatus('fallback', '실시간 AI 연결이 끊겼습니다. 로컬 녹음은 계속 저장됩니다.')
      return
    }
    this.reconnectAttempt++
    const delayMs = Math.min(1000 * 2 ** (this.reconnectAttempt - 1), 8000)
    this.callbacks.onStatus('reconnecting', `재연결 시도 중 (${this.reconnectAttempt}/4)…`)
    this.reconnectTimer = setTimeout(() => {
      void this.connect()
    }, delayMs)
  }

  sendAudio(pcm: ArrayBuffer): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(pcm)
    }
  }

  sendConfig(patch: { mode?: CopilotMode; intensity?: CopilotIntensity }): void {
    if (patch.mode) this.opts.mode = patch.mode
    if (patch.intensity) this.opts.intensity = patch.intensity
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'config',
        mode: this.opts.mode,
        intensity: this.opts.intensity,
        language: this.opts.language,
        keyterms: this.opts.keyterms,
      }))
    }
  }

  ask(query: string): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'ask', query }))
    }
  }

  sendMockUtterance(text: string, speaker?: string): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'mock_utterance', text, speaker }))
    }
  }

  close(): void {
    this.stopped = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: 'stop' }))
        }
        this.ws.close(1000, 'user_stop')
      } catch {
        // ignore
      }
      this.ws = null
    }
    this.callbacks.onStatus('closed')
  }
}
