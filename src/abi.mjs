import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const expected = '6fcfc2dd357d1e2a1c833e090155e1f8b164c9521c3ee77359bb3002f4dcd95b'
let compiled

export function coreModule() {
  if (compiled) return compiled
  const binary = readFileSync(new URL('../core/workbuddy.wasm', import.meta.url))
  if (createHash('sha256').update(binary).digest('hex') !== expected) {
    throw new Error('WorkBuddy 国内版 0.1.8 模块校验失败，请重新安装插件')
  }
  compiled = new WebAssembly.Module(binary)
  return compiled
}

export function invoke(module, method, params = {}, host = offline) {
  let reply
  const imports = {
    call(pointer, length) {
      const request = JSON.parse(view(pointer, length).toString('utf8'))
      reply = host(request.method, request.params)
      if (!Buffer.isBuffer(reply)) reply = Buffer.from(JSON.stringify({ result: reply ?? null }))
      return reply.length
    },
    read(pointer, length) {
      if (reply?.length !== length) return -1
      view(pointer, length).set(reply)
      reply = undefined
      return length
    }
  }
  const api = new WebAssembly.Instance(module, { agent2api: imports }).exports
  if (api.a2a_abi_version() !== 1) throw new Error('不兼容的 Agent2API 插件接口')
  const limit = Math.min(api.a2a_message_limit(), 64 * 1024 * 1024)
  function view(pointer, length) {
    if (pointer <= 0 || length < 0 || length > limit || pointer + length > api.memory.buffer.byteLength) {
      throw new Error('WorkBuddy 插件消息长度无效或超出上限')
    }
    return Buffer.from(api.memory.buffer, pointer, length)
  }
  const input = Buffer.from(JSON.stringify({ method, params: { ...params, provider: 'workbuddy' } }))
  if (input.length > limit) throw new Error('WorkBuddy 请求超出模块限制')
  const pointer = api.a2a_alloc(input.length)
  view(pointer, input.length).set(input)
  const packed = api.a2a_call(pointer, input.length)
  const output = view(Number(packed & 0xffffffffn), Number(packed >> 32n))
  const envelope = JSON.parse(output.toString('utf8'))
  if (envelope.error) {
    const { status, message, code, upstream_code: upstreamCode, reset_at: resetAt } = envelope.error
    throw Object.assign(new Error(message || 'WorkBuddy 调用失败'), { status, code, upstreamCode, resetAt })
  }
  return envelope.result
}

function offline(method) {
  if (method === 'catalog.get') return {}
  if (method === 'clock.now') return Date.now()
  throw new Error('离线调用不支持 ' + method)
}
