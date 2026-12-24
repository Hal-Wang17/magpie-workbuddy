import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"

const loginDomains = ["workbuddy.cn", "codebuddy.cn", "tencent.com", "qq.com", "wechat.com", "tenpay.com"]
const credentialPromptKey = "credentialText"
const profileEndpoint = "https://www.workbuddy.cn/v2/plugin/account"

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

function errorMessage(error) {
  return error?.message || String(error || "WorkBuddy 登录失败")
}

async function verifyRecord(record, signal) {
  const secret = record?.secret ?? {}
  const uid = String(secret.uid ?? "").trim()
  const access = typeof secret.accessToken === "string" ? secret.accessToken.trim() : ""
  if (!uid || !access) throw new Error("WorkBuddy 登录凭据缺少 accessToken 或 uid")
  const headers = {
    Authorization: `Bearer ${access}`,
    "X-User-Id": uid,
    "X-Domain": typeof secret.domain === "string" && secret.domain ? secret.domain : "www.workbuddy.cn",
    "X-Product": "SaaS",
    "X-Requested-With": "XMLHttpRequest",
    Accept: "application/json, text/plain, */*",
    "User-Agent": "WorkBuddy/5.13.1 WorkBuddy/5.13.1 CLI/2.185.0",
  }
  if (secret.enterpriseId) {
    headers["X-Enterprise-Id"] = String(secret.enterpriseId)
    headers["X-Tenant-Id"] = String(secret.enterpriseId)
  }
  if (secret.departmentFullName) headers["X-Department-Info"] = String(secret.departmentFullName)
  const timeout = AbortSignal.timeout(10_000)
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response, body
  try {
    response = await fetch(profileEndpoint, { method: "GET", headers, redirect: "error", signal: active })
    body = await response.json().catch(() => null)
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error("登录已取消"), { status: 499 })
    throw new Error("无法连接 WorkBuddy 核验凭据，请检查网络后重试：" + errorMessage(error))
  }
  if (!response.ok || body?.code !== 0 || !body?.data || typeof body.data !== "object") {
    const status = response.status === 401 || response.status === 403 ? 401 : (response.status || 502)
    throw Object.assign(new Error("WorkBuddy 凭据核验未通过（HTTP " + response.status + "），请确认登录态有效或改用网页登录"), {
      status,
      signIn: status === 401 ? "expired" : undefined,
    })
  }
  const profile = body.data
  if (String(profile.uid ?? "") !== uid) throw new Error("WorkBuddy 凭据返回的账号与 uid 不一致")
  const nextEnterprise = String(profile.enterpriseId ?? "")
  if (nextEnterprise && nextEnterprise !== String(secret.enterpriseId ?? "")) {
    throw new Error("WorkBuddy 凭据返回的企业与凭据中的企业不一致")
  }
  const nextSecret = { ...secret }
  for (const key of ["type", "oneidAccountId", "departmentFullName", "idp", "nickname", "enterpriseName"]) {
    if (typeof profile[key] === "string" && profile[key]) nextSecret[key] = profile[key]
  }
  for (const key of ["type", "oneidAccountId", "departmentFullName", "idp", "domain", "tokenType"]) {
    if (secret[key] && profile[key] && String(secret[key]) !== String(profile[key])) {
      throw new Error("WorkBuddy 凭据返回的授权身份与原记录不一致")
    }
  }
  return { ...record, secret: nextSecret }
}

export async function importCredentials(run, toLogin, source, { signal, desktopOptions } = {}) {
  const context = { flow: randomUUID(), signal, desktopOptions }
  const record = await run("account.normalize", { source }, context)
  signal?.throwIfAborted()
  const expires = Number(record.secret.expiresAt) || 0
  if (!record.secret.refreshToken && expires <= Date.now() + 60_000) {
    throw Object.assign(new Error("登录态已过期且没有刷新凭据，请重新导入或网页登录"), { status: 401, signIn: "expired" })
  }
  // A renewable expired credential is verified and refreshed by Magpie's
  // existing account-locked refresh flow before use. Do not force a refresh
  // here, since that consumes WorkBuddy's rotating refresh token.
  if (expires <= Date.now() + 60_000) return toLogin(record)
  const verified = await verifyRecord(record, signal)
  return toLogin(verified)
}

export function desktopMethod(run, toLogin, options = {}) {
  return {
    type: "api",
    keyless: true,
    label: "Import WorkBuddy desktop session",
    labels: { zh: "导入本机登录态" },
    prompts: [],
    async authorize(_inputs, { signal } = {}) {
      if (signal?.aborted) return failed("登录已取消")
      try {
        return await importCredentials(run, toLogin, { kind: "desktop" }, { signal, desktopOptions: options.desktopOptions })
      } catch (error) {
        return failed(errorMessage(error))
      }
    },
  }
}

export function credentialMethod(run, toLogin) {
  const message = "粘贴 WorkBuddy 国内版登录态 JSON 或 .info 文件内容"
  return {
    type: "api",
    label: "Import credential file",
    labels: { zh: "导入凭据文件" },
    placeholder: "粘贴 JSON 内容，或点击「从文件导入」选择文件",
    prompts: [{
      key: credentialPromptKey,
      type: "password",
      label: message,
      message,
      messages: { zh: message, en: "Paste WorkBuddy China session JSON or .info file content" },
      placeholder: "{\"accessToken\":\"...\",\"uid\":\"...\"}",
    }],
    async authorize(inputs, { signal } = {}) {
      if (signal?.aborted) return failed("登录已取消")
      const content = String(inputs?.[credentialPromptKey] ?? "").trim()
      if (!content) return failed("请粘贴登录态 JSON 或 .info 文件内容")
      try {
        return await importCredentials(run, toLogin, { kind: "file_text", content }, { signal })
      } catch (error) {
        return failed(errorMessage(error))
      }
    },
  }
}

export async function importFiles(run, toLogin, texts, { signal } = {}) {
  const results = []
  for (const text of Array.isArray(texts) ? texts : []) {
    signal?.throwIfAborted()
    if (typeof text !== "string" || !text.trim()) continue
    try {
      results.push(await importCredentials(run, toLogin, { kind: "file_text", content: text }, { signal }))
    } catch (error) {
      results.push(failed(errorMessage(error)))
    }
  }
  return results.slice(0, 100)
}

export function browserMethod(run, toLogin) {
  return {
    type: "oauth",
    label: "Sign in with WorkBuddy China in your browser",
    labels: { zh: "网页登录" },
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
