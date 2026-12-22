import { consumeAuthHashToken } from './client'

beforeEach(() => {
  localStorage.clear()
  window.history.replaceState(null, '', '/')
})

test('해시 라우트 쿼리(#/settings?auth_token=...)에서 토큰을 저장하고 라우트를 보존한다', () => {
  window.history.replaceState(null, '', '/#/settings?auth_token=tok_hash_query&tab=billing')
  expect(consumeAuthHashToken()).toBe(true)
  expect(localStorage.getItem('minuteflow.auth.token')).toBe('tok_hash_query')
  expect(window.location.hash).toBe('#/settings?tab=billing')
})

test('해시 라우트 쿼리에 다른 파라미터가 없으면 쿼리까지 깔끔히 제거한다', () => {
  window.history.replaceState(null, '', '/#/settings?auth_token=tok_only')
  expect(consumeAuthHashToken()).toBe(true)
  expect(localStorage.getItem('minuteflow.auth.token')).toBe('tok_only')
  expect(window.location.hash).toBe('#/settings')
})

test('레거시 해시(#auth_token=...)도 저장하고 #/settings로 복구한다', () => {
  window.history.replaceState(null, '', '/#auth_token=tok_legacy')
  expect(consumeAuthHashToken()).toBe(true)
  expect(localStorage.getItem('minuteflow.auth.token')).toBe('tok_legacy')
  expect(window.location.hash).toBe('#/settings')
})

test('쿼리스트링(?auth_token=...) fallback도 저장하고 해시를 보존한다', () => {
  window.history.replaceState(null, '', '/?auth_token=tok_search&keep=1#/settings')
  expect(consumeAuthHashToken()).toBe(true)
  expect(localStorage.getItem('minuteflow.auth.token')).toBe('tok_search')
  expect(window.location.search).toBe('?keep=1')
  expect(window.location.hash).toBe('#/settings')
})

test('토큰이 없으면 false를 반환하고 URL·저장소를 건드리지 않는다', () => {
  window.history.replaceState(null, '', '/?foo=bar#/record')
  expect(consumeAuthHashToken()).toBe(false)
  expect(localStorage.getItem('minuteflow.auth.token')).toBeNull()
  expect(window.location.search).toBe('?foo=bar')
  expect(window.location.hash).toBe('#/record')
})
