import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'

export const DESKTOP_HELPER = 'desktop.credentials.workbuddy.v1'

const MAX_BYTES = 262144
const MAX_ENTRIES = 2048
const BACKUP_PATTERN = /^workbuddy-desktop\.(.+)\.(\d+)\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.info$/i
const ACCOUNT_KEYS = ['uid', 'nickname', 'type', 'enterpriseId', 'enterpriseName', 'departmentFullName', 'oneidAccountId', 'idp']
const AUTH_KEYS = ['accessToken', 'access_token', 'token', 'refreshToken', 'refresh_token', 'expiresAt', 'expires_at', 'refreshExpiresAt', 'refresh_expires_at', 'domain', 'tokenType']
const AUTH_ALIASES = new Map([
  ['accessToken', ['accessToken', 'access_token', 'token']],
  ['access_token', ['accessToken', 'access_token', 'token']],
  ['token', ['accessToken', 'access_token', 'token']],
  ['refreshToken', ['refreshToken', 'refresh_token']],
  ['refresh_token', ['refreshToken', 'refresh_token']],
  ['expiresAt', ['expiresAt', 'expires_at']],
  ['expires_at', ['expiresAt', 'expires_at']],
  ['refreshExpiresAt', ['refreshExpiresAt', 'refresh_expires_at']],
  ['refresh_expires_at', ['refreshExpiresAt', 'refresh_expires_at']],
])

export function desktopAuthDir({ platform = process.platform, env = process.env, homedir = os.homedir } = {}) {
  if (platform === 'win32') {
    if (!env.LOCALAPPDATA || !path.win32.isAbsolute(env.LOCALAPPDATA)) {
      throw new Error('无法确定 WorkBuddy 本机登录态目录')
    }
    return path.win32.join(env.LOCALAPPDATA, 'CodeBuddyExtension', 'Data', 'Public', 'auth')
  }
  const home = homedir()
  const base = platform === 'darwin'
    ? path.posix.join(home, 'Library', 'Application Support')
    : (env.XDG_DATA_HOME && path.posix.isAbsolute(env.XDG_DATA_HOME)
        ? env.XDG_DATA_HOME
        : path.posix.join(home, '.local', 'share'))
  return path.posix.join(base, 'CodeBuddyExtension', 'Data', 'Public', 'auth')
}

function existsNoLink(target) {
  try {
    const st = fs.lstatSync(target)
    return st.isFile() && !st.isSymbolicLink()
  } catch {
    return false
  }
}

function selectSnapshot(dir) {
  const primary = path.join(dir, 'workbuddy-desktop.info')
  // The official client writes .logged-out on sign-out; backups left behind
  // belong to a signed-out session and must not resurrect it.
  if (existsNoLink(primary + '.logged-out')) {
    throw Object.assign(new Error('WorkBuddy 本机客户端当前处于登出状态，请先在官方客户端登录'), { code: 'logged_out' })
  }
  try {
    const st = fs.lstatSync(primary)
    if (st.isSymbolicLink() || !st.isFile()) throw new Error('本机登录态文件不是普通文件')
    return primary
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  const entries = fs.readdirSync(dir)
  if (entries.length > MAX_ENTRIES) throw new Error('本机登录态目录条目过多')
  const backups = []
  for (const name of entries) {
    const match = BACKUP_PATTERN.exec(name)
    if (match && !match[1].includes('/') && !match[1].includes('\\')) backups.push({ name, stamp: match[1], pid: BigInt(match[2]) })
  }
  backups.sort((a, b) => (a.stamp === b.stamp ? (a.pid < b.pid ? 1 : a.pid > b.pid ? -1 : 0) : a.stamp < b.stamp ? 1 : -1))
  if (backups.length) return path.join(dir, backups[0].name)
  throw Object.assign(new Error('未找到 WorkBuddy 本机登录态文件，请先在官方客户端登录'), { code: 'not_found' })
}

function assertRegularPath(filePath) {
  let current = path.resolve(filePath)
  while (true) {
    const st = fs.lstatSync(current)
    if (st.isSymbolicLink()) {
      throw new Error('本机登录态路径包含符号链接或重解析点')
    }
    const parent = path.dirname(current)
    if (parent === current) return
    current = parent
  }
}

function readRegularFile(filePath) {
  assertRegularPath(filePath)
  const before = fs.lstatSync(filePath)
  if (before.isSymbolicLink() || !before.isFile()) throw new Error('本机登录态文件不是普通文件')
  if (before.size <= 0 || before.size > MAX_BYTES) throw new Error('本机登录态文件大小无效')
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)
  const fd = fs.openSync(filePath, flags)
  try {
    const st = fs.fstatSync(fd)
    if (!st.isFile() || st.size <= 0 || st.size > MAX_BYTES) throw new Error('本机登录态文件大小无效')
    if (before.ino !== st.ino || before.dev !== st.dev || before.mtimeMs !== st.mtimeMs || before.ctimeMs !== st.ctimeMs) {
      throw new Error('本机登录态文件在读取前被替换')
    }
    const buffer = Buffer.alloc(st.size)
    let offset = 0
    while (offset < st.size) {
      const n = fs.readSync(fd, buffer, offset, st.size - offset, offset)
      if (n <= 0) throw new Error('本机登录态文件读取不完整')
      offset += n
    }
    return buffer
  } finally {
    fs.closeSync(fd)
  }
}

function project(value, keys) {
  const result = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result
  for (const key of keys) if (Object.hasOwn(value, key)) result[key] = value[key]
  return result
}

function projectSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('本机登录态必须是单个 JSON 对象')
  }
  const result = project(value, ['edition', 'endpoint', 'prefixPath', 'platform'])
  for (const [group, keys] of [['account', ACCOUNT_KEYS], ['auth', AUTH_KEYS]]) {
    const fields = project(value[group], keys)
    for (const key of keys) {
      const aliases = AUTH_ALIASES.get(key) ?? [key]
      const present = aliases.some(alias => {
        const field = value[group]?.[alias]
        return field !== undefined && field !== null && !(typeof field === 'string' && !field.trim())
      })
      if (!present && Object.hasOwn(value, key)) fields[key] = value[key]
    }
    result[group] = fields
  }
  const content = JSON.stringify(result)
  if (Buffer.byteLength(content) > MAX_BYTES) throw new Error('本机登录态文件大小无效')
  return content
}

// Implements the native.call contract expected by upstream desktop.rs:
// fixed per-OS snapshot path (no caller-supplied path), regular files only,
// 1..256 KiB, { content, sourceId, sourceRevision } with hex SHA-256 ids.
export function readDesktopCredentials(options = {}) {
  const dir = options.dir ?? desktopAuthDir(options)
  const filePath = selectSnapshot(dir)
  const bytes = readRegularFile(filePath)
  const content = projectSnapshot(JSON.parse(bytes.toString('utf8')))
  return {
    content,
    sourceId: createHash('sha256').update(path.resolve(filePath)).digest('hex'),
    sourceRevision: createHash('sha256').update(content).digest('hex'),
  }
}

export function nativeCall(input, options = {}) {
  if (input?.helper !== DESKTOP_HELPER || input?.operation !== 'read') {
    throw Object.assign(new Error('不支持的 WorkBuddy 本机凭据请求'), { code: 'unsupported' })
  }
  const payload = input.payload ?? {}
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).length !== 0) {
    throw Object.assign(new Error('本机凭据请求不接受路径参数'), { code: 'invalid_request' })
  }
  return readDesktopCredentials(options)
}
