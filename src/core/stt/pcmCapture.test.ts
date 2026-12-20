import { downsampleTo16kInt16 } from './pcmCapture'

test('48kHz Float32를 16kHz Int16으로 정확히 1/3 길이로 다운샘플하고 클램핑한다', () => {
  const input = new Float32Array(480)
  for (let i = 0; i < 480; i++) input[i] = i < 240 ? 1.5 : -1.5
  const out = downsampleTo16kInt16(input, 48_000)
  expect(out).toBeInstanceOf(Int16Array)
  expect(out.length).toBe(160)
  expect(out[0]).toBe(0x7fff)
  expect(out[159]).toBe(-0x8000)
})

test('빈 입력이면 빈 Int16Array 반환', () => {
  expect(downsampleTo16kInt16(new Float32Array(0), 48_000).length).toBe(0)
})
