import { Worker } from 'node:worker_threads'
import { AsyncResource } from 'node:async_hooks'

export function execute(method, params, handle, signal) {
  signal?.throwIfAborted()
  const mailbox = new SharedArrayBuffer(1024 * 1024 + 4)
  const flag = new Int32Array(mailbox, 0, 1)
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
    workerData: { method, params, mailbox }, execArgv: []
  })
  const dispatch = AsyncResource.bind(handle)
  return new Promise((resolve, reject) => {
    let finished = false
    const timer = setTimeout(() => finish(new Error('WorkBuddy 操作超时')), 600_000)
    function abort() {
      finish(signal.reason ?? new Error('已取消'))
    }
    function finish(error, result) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (error) {
        Atomics.store(flag, 0, -1)
        Atomics.notify(flag, 0)
        worker.terminate()
        reject(error)
      } else resolve(result)
    }
    function reply(envelope) {
      if (finished) return
      const bytes = Buffer.from(JSON.stringify(envelope))
      if (bytes.length > mailbox.byteLength - 4) return finish(new Error('WorkBuddy 宿主响应过大'))
      new Uint8Array(mailbox, 4).set(bytes)
      Atomics.store(flag, 0, bytes.length)
      Atomics.notify(flag, 0)
    }
    worker.on('message', async message => {
      if (finished) return
      if (message.type === 'result') return finish(null, message.result)
      if (message.type === 'error') {
        const { status, code, upstreamCode, resetAt } = message
        return finish(Object.assign(new Error(message.message), { status, code, upstreamCode, resetAt }))
      }
      try {
        const result = await dispatch(message.name, message.input ?? {})
        reply({ result: result ?? null })
      } catch (error) {
        reply({ error: { message: error.message, status: error.status ?? 502, code: error.code } })
      }
    })
    worker.once('error', error => finish(error))
    worker.once('exit', code => {
      if (!finished) finish(new Error('WorkBuddy 工作线程提前退出 (' + code + ')'))
    })
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
  })
}
