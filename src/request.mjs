import { catalog, baseURL } from './catalog.mjs'
import { run } from './host.mjs'
import { chatResponse } from './chat.mjs'
import { imageResponse } from './images.mjs'

const origin = new URL(baseURL).origin

function failure(status, message, { code, upstreamCode, resetAt } = {}) {
  const type = status >= 500 ? 'upstream_error' : status === 429 ? 'rate_limit_error'
    : status === 401 ? 'authentication_error' : 'invalid_request_error'
  const error = { message, type, code: upstreamCode ?? code ?? status, providerCode: code }
  const headers = {}
  if (Number.isSafeInteger(resetAt) && resetAt > 0) {
    error.resetAt = resetAt
    const delay = Math.ceil((resetAt - Date.now()) / 1000)
    if (status === 429 && delay > 0) headers['retry-after'] = String(delay)
  }
  return Response.json({ error }, { status, headers })
}

export function workbuddyFetch(getContext) {
  return async (input, init) => {
    const request = new Request(input, init)
    const { method, signal } = request
    const url = new URL(request.url)
    signal.throwIfAborted()
    if (url.origin !== origin) return failure(400, '不是 WorkBuddy 国内版服务地址')
    const path = url.pathname.replace(/^\/v[12]\//, '/').replace(/\/$/, '')
    try {
      if (method === 'GET' && url.pathname === '/v3/config') {
        const { models } = await catalog(await getContext(signal))
        return Response.json({ code: 0, msg: 'ok', data: { models } })
      }
      if (method !== 'POST') return failure(405, '请使用 POST 请求')
      if (path === '/images/generations' || path === '/images/edits') {
        return await imageResponse(request, await getContext(signal), run, path === '/images/edits')
      }
      if (path !== '/chat/completions') return failure(404, 'WorkBuddy 不支持该接口')
      const body = await request.json().catch(() => null)
      signal.throwIfAborted()
      if (!Array.isArray(body?.messages) || !body.messages.length) return failure(400, '请提供非空的 messages 数组')
      const session = request.headers.get('x-session-id') || request.headers.get('x-magpie-session')
      return await chatResponse({ body, session }, await getContext(signal))
    } catch (error) {
      signal.throwIfAborted()
      if (error.name === 'AbortError') throw error
      const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 502
      return failure(status, error.message || 'WorkBuddy 请求失败', error)
    }
  }
}
