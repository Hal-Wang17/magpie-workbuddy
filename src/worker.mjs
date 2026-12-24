import { parentPort, workerData } from 'node:worker_threads'
import { coreModule, invoke } from './abi.mjs'

const { mailbox, method, params } = workerData
const flag = new Int32Array(mailbox, 0, 1)

function hostCall(name, input) {
  Atomics.store(flag, 0, 0)
  parentPort.postMessage({ type: 'call', name, input })
  if (Atomics.wait(flag, 0, 0, 310_000) === 'timed-out') throw new Error('宿主响应超时')
  const length = Atomics.load(flag, 0)
  if (length < 1 || length > mailbox.byteLength - 4) throw new Error('宿主响应过大')
  return Buffer.from(mailbox, 4, length)
}

try {
  const result = invoke(coreModule(), method, params, hostCall)
  parentPort.postMessage({ type: 'result', result })
} catch (error) {
  const { status, code, message, upstreamCode, resetAt } = error
  parentPort.postMessage({ type: 'error', status, code, message, upstreamCode, resetAt })
} finally {
  parentPort.close()
}
