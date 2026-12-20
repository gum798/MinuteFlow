export interface DeepgramOptions {
  language?: string
  keyterms?: string[]
  sampleRate?: number
}

export interface ParsedDeepgramTranscript {
  kind: 'transcript'
  text: string
  isFinal: boolean
  speechFinal: boolean
  startSec: number
  endSec: number
  speaker?: string
}

export interface ParsedDeepgramUtteranceEnd {
  kind: 'utterance_end'
}

export type ParsedDeepgramEvent = ParsedDeepgramTranscript | ParsedDeepgramUtteranceEnd | null

interface DeepgramWord {
  word?: string
  punctuated_word?: string
  start?: number
  end?: number
  speaker?: number
}

interface DeepgramPayload {
  type?: string
  is_final?: boolean
  speech_final?: boolean
  start?: number
  duration?: number
  channel?: {
    alternatives?: {
      transcript?: string
      words?: DeepgramWord[]
    }[]
  }
}

export function buildDeepgramUrl(opts: DeepgramOptions = {}): string {
  const params = new URLSearchParams()
  params.set('model', 'nova-3')
  params.set('encoding', 'linear16')
  params.set('sample_rate', String(opts.sampleRate ?? 16000))
  params.set('channels', '1')
  params.set('smart_format', 'true')
  params.set('diarize', 'true')
  params.set('interim_results', 'true')
  params.set('utterance_end_ms', '1000')

  const lang = (opts.language ?? 'ko').toLowerCase()
  if (lang.startsWith('ko')) {
    params.set('language', 'multi')
    params.append('language_hint', 'ko')
    params.append('language_hint', 'en')
  } else {
    params.set('language', lang.split('-')[0])
  }

  for (const raw of (opts.keyterms ?? []).slice(0, 30)) {
    const term = raw.trim()
    if (term) params.append('keyterm', term)
  }

  return `wss://api.deepgram.com/v1/listen?${params.toString()}`
}

function dominantSpeaker(words: DeepgramWord[] | undefined): string | undefined {
  if (!words || words.length === 0) return undefined
  const counts = new Map<number, number>()
  for (const w of words) {
    if (typeof w.speaker !== 'number') continue
    counts.set(w.speaker, (counts.get(w.speaker) ?? 0) + 1)
  }
  if (counts.size === 0) return undefined
  let bestSpeaker = -1
  let bestCount = -1
  for (const [spk, cnt] of counts.entries()) {
    if (cnt > bestCount) {
      bestSpeaker = spk
      bestCount = cnt
    }
  }
  return bestSpeaker >= 0 ? `SPK${bestSpeaker + 1}` : undefined
}

export function parseDeepgramMessage(raw: string): ParsedDeepgramEvent {
  let payload: DeepgramPayload
  try {
    payload = JSON.parse(raw) as DeepgramPayload
  } catch {
    return null
  }
  if (payload.type === 'UtteranceEnd') {
    return { kind: 'utterance_end' }
  }
  if (payload.type !== 'Results') return null
  const alt = payload.channel?.alternatives?.[0]
  const text = alt?.transcript?.trim() ?? ''
  if (!text) return null
  const startSec = typeof payload.start === 'number' ? payload.start : 0
  const duration = typeof payload.duration === 'number' ? payload.duration : 0
  return {
    kind: 'transcript',
    text,
    isFinal: Boolean(payload.is_final),
    speechFinal: Boolean(payload.speech_final),
    startSec,
    endSec: startSec + duration,
    speaker: dominantSpeaker(alt?.words),
  }
}
