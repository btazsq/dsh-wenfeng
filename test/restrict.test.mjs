// restrict-v2 的行为测试：对照真实 ToolsService 语义搭的假 ctx。
// 关键回归点：整个插件生命周期里一次 setExecutor 都不能调；record.dispose()
// 之后 selectExecutor(agent) 必须仍能拿到部署默认 executor（否则会话在下一轮
// turn/start 直接抛 TOOL_EXECUTOR_UNAVAILABLE —— 旧 mute-v1 就这么崩的）。
import { apply } from '../lib/index.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'wf2-'))
process.env.DSH_WENFENG_STATE = join(dir, 'state.json')

let failures = 0
function check(label, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  const ok = a === e
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}  actual=${a}${ok ? '' : ` expected=${e}`}`)
}
function ok(label, cond, detail = '') {
  if (!cond) failures += 1
  console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${detail ? `  ${detail}` : ''}`)
}

class ToolExecutorUnavailableError extends Error {
  constructor() {
    super('The selected tool executor is unavailable. Load an executor in this composition before running the agent.')
    this.code = 'TOOL_EXECUTOR_UNAVAILABLE'
  }
}

// ── 全局：模拟部署默认 executor（挂在 root scope 上）+ 全局工具表 ──
const deploymentExecutor = {
  describe: (defs) => ({ schemas: defs.map((d) => ({ name: d.name })) }),
  execute: async () => ({ ok: true }),
}
const scoped = new Map() // scopeKey → { executor }（teardown 后 executor = undefined，record 留着）
let setExecutorCalls = 0
const globals = new Map([
  ['read', { name: 'read' }],
  ['web_search', { name: 'web_search' }],
])

const listeners = new Map()
const server = { routes: [], register(r) { this.routes.push(r); return () => {} } }
const sectionsByAgent = new Map()
const ownToolsByAgent = new Map()
const restrictionsByAgent = new Map()

const rootRecord = { executor: deploymentExecutor }

function scopeChainOf(scope) {
  return scope === undefined ? [undefined] : [scope]
}

function makeTools(sid) {
  return {
    // 精确复刻 dsh-tools/lib/index.js:477-508 的可见性规则：
    // inherited 要过每一层 admits()；own 无条件可见。
    view(scope) {
      const own = ownToolsByAgent.get(sid) ?? new Map()
      const layers = scope === undefined ? [] : (restrictionsByAgent.get(sid) ?? [])
      const visible = new Map()
      const knownNames = new Set()
      const restrictableNames = new Set()
      for (const [n, d] of globals) {
        knownNames.add(n)
        restrictableNames.add(n)
        if (layers.every((f) => !(f.allow !== undefined && !f.allow.has(n)) && !(f.deny !== undefined && f.deny.has(n)))) visible.set(n, d)
      }
      for (const [n, d] of own) {
        knownNames.add(n)
        visible.set(n, d)
      }
      return { visible, knownNames, restrictableNames }
    },
    definitions(scope) { return [...this.view(scope).visible.values()] },
    // 真实 API 的 scope 来自 scopeOf(ctx)，调用方不传参；这里用 sid 闭包代替。
    restrict(filter) {
      if (filter.allow === undefined && filter.deny === undefined) throw new Error('tools.restrict({}) is a no-op')
      const known = this.view(sid).restrictableNames
      const unknown = [...(filter.allow ?? []), ...(filter.deny ?? [])].filter((n) => !known.has(n))
      if (unknown.length > 0) throw new Error(`tools.restrict() names unknown global tool(s) ${unknown.map((n) => `"${n}"`).join(', ')}`)
      const list = restrictionsByAgent.get(sid) ?? []
      const layer = {
        ...(filter.allow !== undefined ? { allow: new Set(filter.allow) } : {}),
        ...(filter.deny !== undefined ? { deny: new Set(filter.deny) } : {}),
      }
      list.push(layer)
      restrictionsByAgent.set(sid, list)
      let live = true
      return () => {
        if (!live) return
        live = false
        const i = list.indexOf(layer)
        if (i >= 0) list.splice(i, 1)
      }
    },
    setExecutor(ex) {
      setExecutorCalls += 1
      const key = sid
      if (scoped.get(key)?.executor !== undefined || scoped.get(undefined)?.executor !== undefined) {
        throw new Error('Only one tool executor may be registered in each scope')
      }
      const record = { executor: ex }
      scoped.set(key, record)
      return () => { record.executor = undefined } // 关键：record 留下，executor 清空
    },
    selectExecutor(scope) {
      let record
      for (const key of scopeChainOf(scope)) {
        record = scoped.get(key)
        if (record !== undefined) break
      }
      record ??= rootRecord
      if (record?.executor === undefined) throw new ToolExecutorUnavailableError()
      return record.executor
    },
    register(def) {
      const own = ownToolsByAgent.get(sid) ?? new Map()
      ownToolsByAgent.set(sid, own)
      own.set(def.name, def)
      return () => own.delete(def.name)
    },
  }
}

const disposeFns = new Map()
const agentsBySid = new Map()
function makeCtx(sid) {
  return {
    effect(fn) {
      const off = fn()
      if (sid) {
        const list = disposeFns.get(sid) ?? []
        list.push(off)
        disposeFns.set(sid, list)
      }
      return off
    },
    on(ev, cb) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(cb); return () => {} },
    agents: {
      get: (id) => agentsBySid.get(id),
      list: () => [...agentsBySid.values()],
    },
    webServer: server,
    systemPrompt: {
      section(s) {
        const m = sectionsByAgent.get(sid) ?? new Map()
        sectionsByAgent.set(sid, m)
        m.set(s.name, s)
        return () => m.delete(s.name)
      },
      tools() { return () => {} },
    },
    tools: makeTools(sid),
  }
}

apply({
  inject(names, cb) { cb(makeCtx('__root__')) },
  on(ev, cb) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(cb); return () => {} },
  effect(fn) { return fn() },
}, {})

const fire = (ev, payload) => { for (const cb of listeners.get(ev) ?? []) cb(payload) }

function boot(sid) {
  const agent = { id: sid, ctx: makeCtx(sid) }
  agentsBySid.set(sid, agent)
  fire('agent/created', { agent })
  return agent
}

async function post(payload) {
  const route = server.routes.find((r) => r.path === '/api/wenfeng')
  const buf = Buffer.from(JSON.stringify(payload))
  const res = { code: 0, body: null, setHeader() {}, end(b) { this.body = b ? JSON.parse(b) : null } }
  const req = { method: 'POST', url: '/api/wenfeng/state', headers: {}, on(ev, cb) { if (ev === 'data') cb(buf); if (ev === 'end') cb() } }
  await route.handler(req, res)
  return res.body
}

async function get(url) {
  const route = server.routes.find((r) => r.path === '/api/wenfeng')
  const res = { code: 0, body: null, setHeader() {}, end(b) { this.body = b ? JSON.parse(b) : null } }
  await route.handler({ method: 'GET', url, headers: {}, on() {} }, res)
  return res.body
}

const visibleNames = (agent) => agent.ctx.tools.definitions(agent).map((d) => d.name)
const ownTools = (sid) => [...(ownToolsByAgent.get(sid)?.keys() ?? [])]
const sections = (sid) => [...(sectionsByAgent.get(sid)?.keys() ?? [])]
const restrictionCount = (sid) => (restrictionsByAgent.get(sid) ?? []).length

// #1 默认：什么都不做，工具全在
{
  const sid = 'sess-default'
  const agent = boot(sid)
  check('#1 visible', visibleNames(agent), ['read', 'web_search'])
  check('#1 restrictions', restrictionCount(sid), 0)
  check('#1 sections', sections(sid), [])
  check('#1 own tools', ownTools(sid), [])
}

// #2 关工具 → 一层 allow:[] restriction，一个工具都看不见
{
  const sid = 'sess-off'
  const agent = boot(sid)
  const body = await post({ session: sid, tools: false })
  check('#2 echo', [body.tools, body.tone], [false, 'off'])
  check('#2 restrictions', restrictionCount(sid), 1)
  check('#2 allow empty', (restrictionsByAgent.get(sid) ?? [])[0]?.allow?.size, 0)
  check('#2 visible', visibleNames(agent), [])
  check('#2 executor intact', agent.ctx.tools.selectExecutor(agent) === deploymentExecutor, true)
}

// #3 开回来 → restriction 撤掉，工具回来
{
  const sid = 'sess-toggle'
  const agent = boot(sid)
  await post({ session: sid, tools: false })
  check('#3 off visible', visibleNames(agent), [])
  await post({ session: sid, tools: true })
  check('#3 on visible', visibleNames(agent), ['read', 'web_search'])
  check('#3 restrictions', restrictionCount(sid), 0)
}

// #4 关着的时候装新插件（tools/change）→ allow:[] 自动覆盖新工具
{
  const sid = 'sess-change'
  const agent = boot(sid)
  await post({ session: sid, tools: false })
  globals.set('mcp__new__tool', { name: 'mcp__new__tool' })
  fire('tools/change')
  await new Promise((r) => setTimeout(r, 20))
  check('#4 new tool hidden', visibleNames(agent), [])
  check('#4 still one restriction', restrictionCount(sid), 1)
  globals.delete('mcp__new__tool')
}

// #5 文风 + 工具关 → 有 section，没有确定性工具；开回来工具就挂上
{
  const sid = 'sess-tone'
  const agent = boot(sid)
  await post({ session: sid, tools: false, tone: 'fish-tone' })
  check('#5 sections', sections(sid), ['wenfeng:tone'])
  check('#5 own tools off', ownTools(sid), [])
  await post({ session: sid, tools: true })
  check('#5 own tools on', ownTools(sid), ['wenfeng_tone'])
  // own-scope 的 wenfeng_tone 绕不过 restriction —— 工具关着时它必须压根不挂
  await post({ session: sid, tools: false })
  check('#5 own tools removed', ownTools(sid), [])
  check('#5 visible while off', visibleNames(agent), [])
}

// #6 回归：record.dispose()（插件被关 / 热重载）之后会话仍然能跑
{
  const sid = 'sess-unload'
  const agent = boot(sid)
  await post({ session: sid, tools: false })
  for (const off of disposeFns.get(sid) ?? []) { try { off() } catch { /* 忽略 */ } }
  check('#6 restrictions lifted', restrictionCount(sid), 0)
  let crashed = null
  try { agent.ctx.tools.selectExecutor(agent) } catch (e) { crashed = e?.message }
  check('#6 selectExecutor after dispose', crashed, null)
  check('#6 executor is deployment default', agent.ctx.tools.selectExecutor(agent) === deploymentExecutor, true)
}

// #7 回归：整个流程一次 setExecutor 都没调用
check('#7 setExecutor never called', setExecutorCalls, 0)

// #8 /check 诊断路由不碰 selectExecutor，也不因为 executor 缺席而炸
{
  const sid = 'sess-check'
  boot(sid)
  await post({ session: sid, tools: false })
  scoped.set('sess-check', { executor: undefined }) // 模拟坏掉的状态
  const body = await get(`/api/wenfeng/check?session=${encodeURIComponent(sid)}`)
  ok('#8 check ok', body?.ok === true, JSON.stringify(body))
  check('#8 strip kind', body?.strip, 'allow')
  check('#8 toolCount', body?.toolCount, 0)
  check('#8 no error', body?.error, null)
  scoped.delete('sess-check')
}

// #9 重复 sync 幂等：连点两次关闭不会叠两层 restriction
{
  const sid = 'sess-idem'
  boot(sid)
  await post({ session: sid, tools: false })
  await post({ session: sid, tools: false })
  check('#9 one restriction', restrictionCount(sid), 1)
}

rmSync(dir, { recursive: true, force: true })
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
