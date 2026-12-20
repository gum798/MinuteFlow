// 16kHz mono linear16 PCM 스트림 캡처 및 선택적 PC 탭 오디오 믹싱.

const TARGET_SAMPLE_RATE = 16_000
const FRAME_SAMPLES = 1_600 // 100ms @ 16kHz

/**
 * Float32(-1..1) 오디오 샘플을 16kHz Int16 PCM으로 다운샘플·변환한다(순수 함수).
 */
export function downsampleTo16kInt16(input: Float32Array, inputSampleRate: number): Int16Array {
  if (input.length === 0) return new Int16Array(0)
  if (inputSampleRate <= TARGET_SAMPLE_RATE) {
    const out = new Int16Array(input.length)
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]))
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff)
    }
    return out
  }
  const ratio = inputSampleRate / TARGET_SAMPLE_RATE
  const outLen = Math.floor(input.length / ratio)
  const out = new Int16Array(outLen)
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio)
    const end = Math.min(input.length, Math.floor((i + 1) * ratio))
    let sum = 0
    let count = 0
    for (let j = start; j < end; j++) {
      sum += input[j]
      count++
    }
    const avg = count > 0 ? sum / count : 0
    const s = Math.max(-1, Math.min(1, avg))
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff)
  }
  return out
}

const WORKLET_CODE = `
class Pcm16Processor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ratio = sampleRate / ${TARGET_SAMPLE_RATE}
    this.buffer = new Int16Array(${FRAME_SAMPLES})
    this.offset = 0
  }
  process(inputs) {
    const input = inputs[0] && inputs[0][0]
    if (!input || input.length === 0) return true
    const step = this.ratio > 1 ? this.ratio : 1
    for (let pos = 0; pos < input.length; pos += step) {
      const idx = Math.floor(pos)
      const s = Math.max(-1, Math.min(1, input[idx]))
      this.buffer[this.offset++] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff)
      if (this.offset >= ${FRAME_SAMPLES}) {
        const copy = this.buffer.slice()
        this.port.postMessage(copy.buffer, [copy.buffer])
        this.offset = 0
      }
    }
    return true
  }
}
registerProcessor('mf-pcm16-processor', Pcm16Processor)
`

export interface PcmCaptureHandle {
  stop(): void
}

export async function startPcmCapture(
  stream: MediaStream,
  onFrame: (pcm: ArrayBuffer) => void,
): Promise<PcmCaptureHandle> {
  const AudioCtor: typeof AudioContext =
    (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext })
      .AudioContext ??
    (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext!

  const ctx = new AudioCtor()
  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => {})
  }
  const source = ctx.createMediaStreamSource(stream)
  let stopped = false
  let cleanupNode: () => void = () => {}

  // AudioWorklet 지원 시 사용, 미지원/실패 시 ScriptProcessorNode 폴백
  if (ctx.audioWorklet && typeof URL.createObjectURL === 'function') {
    let moduleUrl = ''
    try {
      moduleUrl = URL.createObjectURL(new Blob([WORKLET_CODE], { type: 'application/javascript' }))
      await ctx.audioWorklet.addModule(moduleUrl)
      const worklet = new AudioWorkletNode(ctx, 'mf-pcm16-processor')
      worklet.port.onmessage = ev => {
        if (!stopped && ev.data instanceof ArrayBuffer) onFrame(ev.data)
      }
      source.connect(worklet)
      cleanupNode = () => {
        worklet.port.onmessage = null
        try { source.disconnect(worklet) } catch { /* ignore */ }
        try { worklet.disconnect() } catch { /* ignore */ }
      }
      URL.revokeObjectURL(moduleUrl)
      return {
        stop() {
          if (stopped) return
          stopped = true
          cleanupNode()
          try { source.disconnect() } catch { /* ignore */ }
          void ctx.close().catch(() => {})
        },
      }
    } catch {
      if (moduleUrl) URL.revokeObjectURL(moduleUrl)
      // fall through to ScriptProcessorNode
    }
  }

  // ScriptProcessorNode 폴백 (구형 브라우저/테스트 환경)
  const proc = ctx.createScriptProcessor(4096, 1, 1)
  let pending: number[] = []
  proc.onaudioprocess = ev => {
    if (stopped) return
    const input = ev.inputBuffer.getChannelData(0)
    const pcm = downsampleTo16kInt16(input, ctx.sampleRate)
    for (let i = 0; i < pcm.length; i++) pending.push(pcm[i])
    while (pending.length >= FRAME_SAMPLES) {
      const frame = new Int16Array(pending.slice(0, FRAME_SAMPLES))
      pending = pending.slice(FRAME_SAMPLES)
      onFrame(frame.buffer)
    }
  }
  const silentGain = ctx.createGain()
  silentGain.gain.value = 0
  source.connect(proc)
  proc.connect(silentGain)
  silentGain.connect(ctx.destination)
  cleanupNode = () => {
    proc.onaudioprocess = null
    try { source.disconnect(proc) } catch { /* ignore */ }
    try { proc.disconnect() } catch { /* ignore */ }
    try { silentGain.disconnect() } catch { /* ignore */ }
  }

  return {
    stop() {
      if (stopped) return
      stopped = true
      cleanupNode()
      try { source.disconnect() } catch { /* ignore */ }
      void ctx.close().catch(() => {})
    },
  }
}

export interface MixedStreamHandle {
  stream: MediaStream
  hasTabAudio: boolean
  cleanup(): void
}

/**
 * 마이크 스트림과 (선택) PC 화상회의 탭 오디오를 단일 MediaStream으로 믹싱한다.
 */
export async function acquireMixedAudioStream(includeDisplayAudio: boolean): Promise<MixedStreamHandle> {
  const micStream = await navigator.mediaDevices.getUserMedia({ audio: true })
  if (!includeDisplayAudio || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
    return {
      stream: micStream,
      hasTabAudio: false,
      cleanup: () => micStream.getTracks().forEach(t => t.stop()),
    }
  }

  let displayStream: MediaStream | null = null
  try {
    displayStream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })
    // 비디오 트랙은 권한 프롬프트 통과 용도뿐이므로 즉시 정지한다.
    displayStream.getVideoTracks().forEach(t => t.stop())
    const audioTracks = displayStream.getAudioTracks()
    if (audioTracks.length === 0) {
      return {
        stream: micStream,
        hasTabAudio: false,
        cleanup: () => micStream.getTracks().forEach(t => t.stop()),
      }
    }

    const AudioCtor: typeof AudioContext =
      (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext })
        .AudioContext ??
      (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext!
    const ctx = new AudioCtor()
    if (ctx.state === 'suspended') await ctx.resume().catch(() => {})
    const dest = ctx.createMediaStreamDestination()
    ctx.createMediaStreamSource(micStream).connect(dest)
    ctx.createMediaStreamSource(new MediaStream(audioTracks)).connect(dest)

    return {
      stream: dest.stream,
      hasTabAudio: true,
      cleanup: () => {
        micStream.getTracks().forEach(t => t.stop())
        displayStream?.getTracks().forEach(t => t.stop())
        void ctx.close().catch(() => {})
      },
    }
  } catch {
    displayStream?.getTracks().forEach(t => t.stop())
    return {
      stream: micStream,
      hasTabAudio: false,
      cleanup: () => micStream.getTracks().forEach(t => t.stop()),
    }
  }
}
