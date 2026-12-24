import { randomUUID } from 'node:crypto'
import { run } from './host.mjs'

function mergeCall(message, part) {
  message.tool_calls ??= []
  const index = part.index ?? 0
  if (!Number.isSafeInteger(index) || index < 0 || index >= 1024) throw new Error('工具调用编号无效')
  const call = message.tool_calls[index] ??= { type: 'function', function: { name: '', arguments: '' } }
  if (part.id) call.id = part.id
  if (part.type) call.type = part.type
  call.function.name += part.function?.name ?? ''
  call.function.arguments += part.function?.arguments ?? ''
}

function completion(bytes, model) {
  const choices = new Map()
  const result = { object: 'chat.completion' }
  for (const line of bytes.toString('utf8').split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') continue
    const event = JSON.parse(data)
    for (const key of ['id', 'created', 'model', 'system_fingerprint', 'service_tier', 'usage']) {
      if (event[key] != null) result[key] = event[key]
    }
    for (const choice of event.choices ?? []) {
      const index = choice.index ?? 0
      const target = choices.get(index) ?? { index, message: { role: 'assistant', content: null }, finish_reason: null }
      choices.set(index, target)
      const delta = choice.delta ?? choice.message ?? {}
      for (const key of ['content', 'reasoning_content', 'reasoning', 'refusal']) {
        if (typeof delta[key] === 'string') target.message[key] = (target.message[key] ?? '') + delta[key]
      }
      for (const call of delta.tool_calls ?? []) mergeCall(target.message, call)
      if (choice.finish_reason) target.finish_reason = choice.finish_reason
    }
  }
  if (!choices.size) throw new Error('WorkBuddy 未返回对话内容')
  result.id ??= 'chatcmpl-' + randomUUID()
  result.created ??= Math.floor(Date.now() / 1000)
  result.model ??= model || 'auto'
  result.choices = [...choices.values()].sort((left, right) => left.index - right.index)
  return Response.json(result)
}

async function collect(params, context) {
  const chunks = []
  let size = 0
  context.head = () => null
  context.chunk = chunk => {
    size += chunk.length
    if (size > 64 * 1024 * 1024) throw new Error('回复过大，请使用流式请求')
    chunks.push(chunk)
  }
  await run('conversation', params, context)
  return completion(Buffer.concat(chunks, size), params.body.model)
}

export function chatResponse(params, context) {
  if (params.body.stream !== true) return collect(params, context)
  const cancel = new AbortController()
  context.signal = AbortSignal.any([context.signal, cancel.signal])
  const { signal } = context
  let controller, unblock, started = false, sentError = false
  const body = new ReadableStream({
    start(stream) { controller = stream },
    pull() { unblock?.() },
    cancel(reason) { cancel.abort(reason); unblock?.() }
  }, new ByteLengthQueuingStrategy({ highWaterMark: 128 * 1024 }))
  return new Promise((resolve, reject) => {
    context.head = ({ status }) => {
      const headers = { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' }
      const response = new Response(body, { status, headers })
      started = true
      resolve(response)
    }
    context.chunk = async chunk => {
      if (!started) throw new Error('WorkBuddy 未发送响应头')
      if (chunk.includes('"error"')) sentError = /^data:\s*\{\s*"error"\s*:/.test(chunk.toString('utf8'))
      controller.enqueue(chunk)
      if (controller.desiredSize <= 0) {
        await new Promise(resolvePull => { unblock = resolvePull })
        unblock = undefined
      }
    }
    run('conversation', params, context).then(() => {
      if (!started) reject(new Error('WorkBuddy 未返回流式内容'))
      if (!cancel.signal.aborted) controller.close()
    }, error => {
      unblock?.()
      if (!started) return reject(error)
      if (cancel.signal.aborted) return
      if (signal.aborted) return controller.error(signal.reason)
      if (!sentError) {
        const detail = { type: 'upstream_error', message: error.message, status: error.status || 502 }
        controller.enqueue(Buffer.from('data: ' + JSON.stringify({ error: detail }) + '\n\n'))
      }
      controller.close()
    })
  })
}
