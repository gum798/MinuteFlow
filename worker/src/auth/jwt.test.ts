import { describe, expect, test } from 'vitest'
import { generateOtpCode, sha256Hex, signJwt, verifyJwt } from './jwt'

describe('jwt & crypto utils', () => {
  test('signJwt / verifyJwt 정상 왕복', async () => {
    const now = 1_700_000_000_000
    const token = await signJwt({ sub: 'user-1', email: 'a@b.com', typ: 'session' }, 'secret-key', 60, now)
    const claims = await verifyJwt(token, 'secret-key', now + 30_000)
    expect(claims?.sub).toBe('user-1')
    expect(claims?.email).toBe('a@b.com')
    expect(claims?.typ).toBe('session')
  })

  test('만료된 JWT는 null 반환', async () => {
    const now = 1_700_000_000_000
    const token = await signJwt({ sub: 'user-1', typ: 'session' }, 'secret-key', 10, now)
    expect(await verifyJwt(token, 'secret-key', now + 15_000)).toBeNull()
  })

  test('서명이 다르거나 변조된 JWT는 null 반환', async () => {
    const now = 1_700_000_000_000
    const token = await signJwt({ sub: 'user-1', typ: 'session' }, 'secret-a', 60, now)
    expect(await verifyJwt(token, 'secret-b', now)).toBeNull()
    expect(await verifyJwt(`${token}x`, 'secret-a', now)).toBeNull()
  })

  test('generateOtpCode는 6자리 숫자 문자열', () => {
    const code = generateOtpCode()
    expect(code).toMatch(/^\d{6}$/)
  })

  test('sha256Hex는 결정적 64자리 hex', async () => {
    const h1 = await sha256Hex('hello')
    const h2 = await sha256Hex('hello')
    expect(h1).toHaveLength(64)
    expect(h1).toBe(h2)
  })
})
