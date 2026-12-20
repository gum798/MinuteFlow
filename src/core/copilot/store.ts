import type { CopilotIntensity, CopilotMode, InsightKind, LiveInsight } from '../types'
import { dismissInsight, togglePinInsight } from '../store/insights'

export interface CopilotLine {
  speaker?: string
  text: string
  startSec: number
  endSec: number
}

export interface PendingInsight {
  pendingId: string
  kind: InsightKind
  label: string
  timestampSec: number
}

export type LiveConnectionStatus = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'fallback' | 'closed'

export interface CopilotState {
  active: boolean
  status: LiveConnectionStatus
  statusMessage: string | null
  providerMode: 'live' | 'mock' | null
  mode: CopilotMode
  intensity: CopilotIntensity
  hasTabAudio: boolean
  remainingSec: number | null
  billedSec: number
  lines: CopilotLine[]
  interim: string
  interimSpeaker?: string
  pending: PendingInsight[]
  insights: LiveInsight[]
}

const INITIAL: CopilotState = {
  active: false,
  status: 'idle',
  statusMessage: null,
  providerMode: null,
  mode: 'meeting',
  intensity: 'balanced',
  hasTabAudio: false,
  remainingSec: null,
  billedSec: 0,
  lines: [],
  interim: '',
  pending: [],
  insights: [],
}

interface CopilotDriver {
  ask(query: string): void
  sendConfig(patch: { mode?: CopilotMode; intensity?: CopilotIntensity }): void
  sendMockUtterance(text: string, speaker?: string): void
}

let state: CopilotState = INITIAL
let driver: CopilotDriver | null = null
const listeners = new Set<() => void>()

function emit(patch: Partial<CopilotState>): void {
  state = { ...state, ...patch }
  for (const l of [...listeners]) l()
}

export function subscribeCopilot(cb: () => void): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

export function getCopilotState(): CopilotState {
  return state
}

export function askCopilot(query: string): void {
  const trimmed = query.trim()
  if (!trimmed || !driver) return
  driver.ask(trimmed)
}

export function updateLiveCopilotConfig(patch: { mode?: CopilotMode; intensity?: CopilotIntensity }): void {
  emit(patch)
  driver?.sendConfig(patch)
}

export function sendMockUtterance(text: string, speaker?: string): void {
  if (!text.trim() || !driver) return
  driver.sendMockUtterance(text.trim(), speaker)
}

export async function pinLiveInsight(id: number): Promise<void> {
  const target = state.insights.find(i => i.id === id)
  if (!target) return
  const nextPinned = !target.pinned
  emit({
    insights: state.insights.map(i => (i.id === id ? { ...i, pinned: nextPinned } : i)),
  })
  await togglePinInsight(id, nextPinned).catch(() => {})
}

export async function dismissLiveInsight(id: number): Promise<void> {
  emit({
    insights: state.insights.filter(i => i.id !== id),
  })
  await dismissInsight(id, true).catch(() => {})
}

export const __copilotInternal = {
  start(opts: { mode: CopilotMode; intensity: CopilotIntensity; hasTabAudio: boolean; driver: CopilotDriver }): void {
    driver = opts.driver
    state = {
      ...INITIAL,
      active: true,
      status: 'connecting',
      mode: opts.mode,
      intensity: opts.intensity,
      hasTabAudio: opts.hasTabAudio,
    }
    for (const l of [...listeners]) l()
  },
  setStatus(status: LiveConnectionStatus, message?: string): void {
    emit({ status, statusMessage: message ?? null })
  },
  setReady(info: { providerMode: 'live' | 'mock'; remainingSec: number }): void {
    emit({ providerMode: info.providerMode, remainingSec: info.remainingSec, status: 'live', statusMessage: null })
  },
  setUsage(billedSec: number, remainingSec: number): void {
    emit({ billedSec, remainingSec })
  },
  addLine(line: CopilotLine): void {
    emit({ lines: [...state.lines, line], interim: '', interimSpeaker: undefined })
  },
  setInterim(text: string, speaker?: string): void {
    emit({ interim: text, interimSpeaker: speaker })
  },
  addPending(item: PendingInsight): void {
    emit({ pending: [item, ...state.pending.filter(p => p.pendingId !== item.pendingId)] })
  },
  addInsight(insight: LiveInsight): void {
    const filteredPending = insight.remoteId
      ? state.pending.filter(p => p.pendingId !== insight.remoteId)
      : state.pending
    const exists = insight.remoteId
      ? state.insights.some(i => i.remoteId === insight.remoteId)
      : false
    const nextInsights = exists
      ? state.insights.map(i => (i.remoteId === insight.remoteId ? insight : i))
      : [insight, ...state.insights]
    emit({ pending: filteredPending, insights: nextInsights })
  },
  stop(): void {
    driver = null
    emit({ active: false, status: 'closed', interim: '', pending: [] })
  },
  reset(): void {
    driver = null
    state = INITIAL
    for (const l of [...listeners]) l()
  },
}
