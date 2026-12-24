import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"

const loginDomains = ["workbuddy.cn", "codebuddy.cn", "tencent.com", "qq.com", "wechat.com", "tenpay.com"]

function officialUrl(value) {
  const url = new URL(value)
  const trusted = loginDomains.some(domain => url.hostname === domain || url.hostname.endsWith("." + domain))
  if (!trusted || url.protocol !== "https:" || url.port || url.username || url.password) {
    throw new Error("无效的 WorkBuddy 授权地址")
  }
  return url.href
}

function failed(error) {
  return { type: "failed", error }
}

export function browserMethod(run, toLogin) {
  return {
    type: "oauth",
    label: "Sign in with WorkBuddy China in your browser",
    labels: { zh: "WorkBuddy 国内版网页登录" },
    prompts: [],
    async authorize(_inputs, { signal } = {}) {
      if (signal?.aborted) return failed("登录已取消")
      const flow = randomUUID()
      const timeout = AbortSignal.timeout(600_000)
      const stop = new AbortController()
      const context = { flow, signal: AbortSignal.any([timeout, signal].filter(Boolean)) }
      let claimed = false

      async function cleanup() {
        context.signal = undefined
        await run("login.cancel", { flow }, context).catch(() => {})
      }

      let start, url
      try {
        start = await run("login.start", { flow, method: "browser", payload: { methodIndex: 0 } }, context)
        context.signal.throwIfAborted()
        if (start.flow !== flow) throw new Error("登录流程不匹配")
        url = officialUrl(start.url)
      } catch {
        await cleanup()
        return failed(signal?.aborted ? "登录已取消" : "无法启动 WorkBuddy 网页登录，请检查网络后重试。")
      }

      return {
        url,
        method: "auto",
        instructions: start.instructions || "请在 WorkBuddy 官方页面完成登录，Magpie 将自动继续。",
        async cancel() {
          stop.abort()
          if (claimed) return
          claimed = true
          await cleanup()
        },
        async callback(_code, { signal: callbackSignal } = {}) {
          if (claimed) return failed("登录流程已结束或正在处理")
          claimed = true
          const active = AbortSignal.any([timeout, stop.signal, callbackSignal ?? signal].filter(Boolean))
          context.signal = active
          const interval = start.poll_interval_ms > 0 ? start.poll_interval_ms : 3000
          try {
            while (true) {
              active.throwIfAborted()
              const result = await run("login.poll", { flow }, context)
              active.throwIfAborted()
              if (result.state === "done" && result.account) return toLogin(result.account)
              if (result.state !== "pending") return failed("WorkBuddy 授权失败或已过期，请重新登录。")
              await delay(interval, undefined, { signal: active })
            }
          } catch {
            if (timeout.aborted) return failed("WorkBuddy 登录已超时，请重新登录。")
            return failed(active.aborted ? "登录已取消" : "WorkBuddy 登录失败，请重新登录。")
          } finally {
            await cleanup()
          }
        },
      }
    },
  }
}
