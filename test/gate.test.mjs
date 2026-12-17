// gate-v5 的行为测试：对照真实 ToolsService 语义搭的假 ctx。
//
// 四个关键回归点：
//   1. 关掉工具调用之后，模型**只看得见一个**工具：wenfeng_tools_on。
//   2. 那个工具能被真正执行，执行完本会话的工具就全部回来（闸门自己拆掉）。
//   3. 挂闸门失败（register 抛错）时**必须保持全开** —— 绝不能出现「工具全藏了、
//      又没有口子能打开」的死局。
//   4. 全程一次 setExecutor 都不能调；record.dispose() 之后
//      selectExecutor(agent) 仍必须拿到部署默认 executor（旧 mute-v1 就是在这里
//      崩的 —— 每一轮 turn/start 在 systemPrompt.assemble() 里抛
//      TOOL_EXECUTOR_UNAVAILABLE）。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 必须在导入 lib/index.js **之前**设好：STATE_FILE 是模块加载时算的常量。
// 用静态 import 的话，它会被提升到赋值之前执行，测试就会写进真实的 state.json。
const dir = mkdtempSync(join(tmpdir(), 'wf5-'))
process.env.DSH_WENFENG_STATE = join(dir, 'state.json')
const { apply } = await import('../lib/index.js')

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
const has = (label, text, needle) => ok(label, String(text ?? '').includes(needle), `missing "${needle}"`)
const hasNot = (label, text, needle) => ok(label, !String(text ?? '').includes(needle), `unexpected "${needle}"`)

class ToolExecutorUnavailableError extends Error {
  constructor() {
    super('The selected tool executor is unavailable. Load an executor in this composition before running the agent.')
    this.code = 'TOOL_EXECUTOR_UNAVAILABLE'
  }
}

// ── 全局：模拟部署默认 executor（挂在某个 scope 上）+ 全局工具表 ──
const deploymentExecutor = {
  describe: (defs) => ({ schemas: defs.map((d) => ({ name: d.name })) }),
  execute: async () => ({ ok: true }),
}
const scoped = new Map() // scopeKey → { executor }（teardown 后 executor = undefined，record 留着）
let setExecutorCalls = 0

function tool(name, result) {
  return {
    name,
    description: `${name} 的完整说明，这一段很长，里面有用法、注意事项和边界条件。`,
    parameters: {
      type: 'object',
      properties: { q: { type: 'string', description: '要查的东西' } },
      required: ['q'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
    },
    timeoutMs: 30_000,
    execute: async (args) => ({ text: `${result}:${args?.q ?? ''}` }),
  }
}

const globals = new Map([
  ['read', tool('read', 'read')],
  ['web_search', tool('web_search', 'web_search')],
])

const listeners = new Map()
const server = { routes: [], register(r) { this.routes.push(r); return () => {} } }
const sectionsByAgent = new Map()
const ownToolsByAgent = new Map()
const restrictionsByAgent = new Map()

const rootRecord = { executor: deploymentExecutor }

// 让某个 sid 的 register 抛错，用来验证「挂不上口子就别关工具」
const registerFailsFor = new Set()

function makeTools(sid) {
  return {
    /**
     * 精确复刻 dsh-tools/lib/index.js:477-508：
     *   inherited（global + 祖先层）要过每层 admits()；
     *   own 层无条件覆盖 visible / registrations / knownNames。
     */
    view(scope) {
      const own = ownToolsByAgent.get(sid) ?? new Map()
      const filters = restrictionsByAgent.get(sid) ?? []
      const visible = new Map()
      const knownNames = new Set()
      const restrictableNames = new Set()
      const registrations = new Map()
      for (const [n, d] of globals) {
        knownNames.add(n)
        restrictableNames.add(n)
        // ToolLayer.admits(name)（:392-395）
        let admitted = true
        for (const f of filters) {
          if (f.allow !== undefined && !f.allow.has(n)) admitted = false
          if (f.deny !== undefined && f.deny.has(n)) admitted = false
        }
        if (admitted) {
          visible.set(n, d)
          registrations.set(n, { definition: d })
        }
      }
      for (const [n, reg] of own) {
        knownNames.add(n)
        visible.set(n, reg.definition) // own 层不看 admits
        registrations.set(n, reg)
      }
      return { visible, knownNames, restrictableNames, registrations }
    },
    definitions(scope) { return [...this.view(scope).visible.values()] },
    register(def, options) {
      if (registerFailsFor.has(sid)) throw new Error('register 故意失败')
      const own = ownToolsByAgent.get(sid) ?? new Map()
      ownToolsByAgent.set(sid, own)
      const reg = { definition: def, when: options?.when }
      own.set(def.name, reg)
      // 真实语义：ScopedLayers 的 onChange 会 emit tools/change（:410-412）
      queueMicrotask(() => { for (const cb of listeners.get('tools/change') ?? []) cb() })
      return () => own.delete(def.name)
    },
    // 真实 API 的 scope 来自 scopeOf(ctx)，调用方不传参；这里用 sid 闭包代替。
    restrict(filter) {
      if (filter === undefined || (filter.allow === undefined && filter.deny === undefined)) {
        throw new Error('tools.restrict({}) is a no-op')
      }
      const names = [...(filter.allow ?? []), ...(filter.deny ?? [])]
      if (names.includes('run_code')) throw new Error('tools.restrict() cannot name reserved run_code')
      const known = this.view(sid).restrictableNames
      const unknown = names.filter((n) => !known.has(n))
      if (unknown.length > 0) throw new Error(`tools.restrict() names unknown global tool(s) "${unknown.join('", "')}"`)
      const compiled = {
        ...(filter.allow !== undefined ? { allow: new Set(filter.allow) } : {}),
        ...(filter.deny !== undefined ? { deny: new Set(filter.deny) } : {}),
      }
      const list = restrictionsByAgent.get(sid) ?? []
      restrictionsByAgent.set(sid, list)
      list.push(compiled)
      queueMicrotask(() => { for (const cb of listeners.get('tools/change') ?? []) cb() })
      return () => {
        const i = list.indexOf(compiled)
        if (i >= 0) list.splice(i, 1)
      }
    },
    setExecutor(ex) {
      setExecutorCalls += 1
      const key = sid
      if (scoped.get(key)?.executor !== undefined) {
        throw new Error('Only one tool executor may be registered in each scope')
      }
      const record = { executor: ex }
      scoped.set(key, record)
      return () => { record.executor = undefined } // 关键：record 留下，executor 清空
    },
    selectExecutor(scope) {
      const record = scoped.get(scope) ?? rootRecord
      if (record?.executor === undefined) throw new ToolExecutorUnavailableError()
      return record.executor
    },
    // 执行路径：pipeline 的 resolveExecution → executable() → visible
    async execute(name, args) {
      const view = this.view(sid)
      const found = view.visible.get(name)
      if (!found) throw new Error(`unknown tool ${name}`)
      return found.execute(args, { name })
    },
  }
}

const disposeFns = new Map()
const agentsBySid = new Map()
const skillsByAgent = new Map()
const skillLayers = new Map()
let skillRegisterCalls = 0

// 近似真实语义：同层同名「先到先得」，后来者拿空 disposer。
function makeSkills(sid) {
  if (!skillLayers.has(sid)) skillLayers.set(sid, new Map())
  const own = skillLayers.get(sid)
  return {
    register(def) {
      skillRegisterCalls += 1
      if (own.has(def.name)) return () => {}
      own.set(def.name, def)
      const list = skillsByAgent.get(sid) ?? []
      skillsByAgent.set(sid, list)
      list.push(def.name)
      return () => { own.delete(def.name) }
    },
    list() { return [...own.values()] },
  }
}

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
    skills: makeSkills(sid),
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

function boot(sid) {
  const agent = { id: sid, ctx: makeCtx(sid) }
  agentsBySid.set(sid, agent)
  for (const cb of listeners.get('agent/created') ?? []) cb({ agent })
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

const settle = () => new Promise((r) => setTimeout(r, 30))
const visibleNames = (agent) => agent.ctx.tools.definitions(agent).map((d) => d.name)
const ownTools = (sid) => [...(ownToolsByAgent.get(sid)?.keys() ?? [])]
const restrictions = (sid) => (restrictionsByAgent.get(sid) ?? []).length
const sections = (sid) => [...(sectionsByAgent.get(sid)?.keys() ?? [])]
// 这个会话当前挂着的技能名（按挂载顺序，可能重复，因为同一份会重复注册）
const skillNames = (sid) => skillLayers.get(sid) ? [...skillLayers.get(sid).keys()] : []
const sectionText = (sid, name) => sectionsByAgent.get(sid)?.get(name)?.text ?? ''

// #1 默认（开）：工具全在，没有 gate、没有 restriction、没有 own 工具
{
  const sid = 'sess-default'
  const agent = boot(sid)
  check('#1 visible', visibleNames(agent), ['read', 'web_search'])
  check('#1 own tools', ownTools(sid), [])
  check('#1 restrictions', restrictions(sid), 0)
  check('#1 sections', sections(sid), [])
}

// #2 关掉：只剩一个口子，其余全部不可见也不可执行
{
  const sid = 'sess-off'
  const agent = boot(sid)
  const body = await post({ session: sid, tools: false })
  check('#2 echo', [body.tools, body.tone], [false, 'off'])
  check('#2 only the gate tool is visible', visibleNames(agent), ['wenfeng_tools_on'])
  check('#2 own tools', ownTools(sid), ['wenfeng_tools_on'])
  check('#2 one restriction', restrictions(sid), 1)
  // 真实工具确实调不到了
  let err = null
  try { await agent.ctx.tools.execute('read', { q: 'x' }) } catch (e) { err = e?.message }
  ok('#2 read not executable', err !== null, String(err))
  check('#2 executor intact', agent.ctx.tools.selectExecutor(agent) === deploymentExecutor, true)
}

// #3 调用口子 → 本会话工具全部回来，闸门自己拆掉
{
  const sid = 'sess-on'
  const agent = boot(sid)
  await post({ session: sid, tools: false })
  check('#3 gated', visibleNames(agent), ['wenfeng_tools_on'])
  const result = await agent.ctx.tools.execute('wenfeng_tools_on', {})
  await settle()
  ok('#3 tool reports ok', result?.ok === true, JSON.stringify(result))
  check('#3 all tools back', visibleNames(agent), ['read', 'web_search'])
  check('#3 own tools cleared', ownTools(sid), [])
  check('#3 restriction removed', restrictions(sid), 0)
  const state = await get(`/api/wenfeng/state?session=${encodeURIComponent(sid)}`)
  check('#3 state is on', state?.tools, true)
  check('#3 tools work again', await agent.ctx.tools.execute('read', { q: 'x' }), { text: 'read:x' })
}

// #4 幂等：连关两次不会叠 restriction / 叠口子
{
  const sid = 'sess-idem'
  const agent = boot(sid)
  await post({ session: sid, tools: false })
  await post({ session: sid, tools: false })
  await settle()
  check('#4 one gate tool', ownTools(sid), ['wenfeng_tools_on'])
  check('#4 one restriction', restrictions(sid), 1)
  check('#4 still only gate visible', visibleNames(agent), ['wenfeng_tools_on'])
}

// #5 关着的时候装了新工具（tools/change）→ 新工具同样被 allow:[] 盖住
{
  const sid = 'sess-change'
  const agent = boot(sid)
  await post({ session: sid, tools: false })
  globals.set('mcp__new__tool', tool('mcp__new__tool', 'new'))
  for (const cb of listeners.get('tools/change') ?? []) cb()
  await settle()
  check('#5 new tool still hidden', visibleNames(agent), ['wenfeng_tools_on'])
  check('#5 no extra restriction', restrictions(sid), 1)
  globals.delete('mcp__new__tool')
  for (const cb of listeners.get('tools/change') ?? []) cb()
  await settle()
}

// #6 文风 + 关工具：提示词节在，但 wenfeng_deslop 不挂（它绕开 restriction），
//    技能也不挂（skill 工具被藏了，挂上也没人看得见）
{
  const sid = 'sess-tone-off'
  const agent = boot(sid)
  await post({ session: sid, tools: false, tone: 'office' })
  await settle()
  check('#6 tone section present', sections(sid), ['wenfeng:tone'])
  check('#6 tone tool not registered', ownTools(sid), ['wenfeng_tools_on'])
  check('#6 only gate visible', visibleNames(agent), ['wenfeng_tools_on'])
  check('#6 no skill registered', skillNames(sid), [])
  // 工具关着时提示词里不能出现「去加载 skill」——那是空指路
  hasNot('#6 no skill pointer in prompt', sectionText(sid, 'wenfeng:tone'), '深度手册')
}

// #7 文风 + 开工具：wenfeng_deslop 挂上且可执行，技能也挂上
{
  const sid = 'sess-tone-on'
  const agent = boot(sid)
  await post({ session: sid, tone: 'office' })
  await settle()
  check('#7 tone section', sections(sid), ['wenfeng:tone'])
  check('#7 tone tool registered', ownTools(sid), ['wenfeng_deslop'])
  check('#7 tone tool visible', visibleNames(agent).includes('wenfeng_deslop'), true)
  ok('#7 tone executable', typeof agent.ctx.tools.view(sid).visible.get('wenfeng_deslop')?.execute === 'function')
  check('#7 skill registered', skillNames(sid), ['wenfeng-office'])
  has('#7 prompt points at the skill', sectionText(sid, 'wenfeng:tone'), 'wenfeng-office')
}

// #7b 技能只在该档挂：切小说换名，切回默认摘掉
{
  const sid = 'sess-skill-switch'
  boot(sid)
  await post({ session: sid, tone: 'novel' })
  await settle()
  check('#7b novel skill', skillNames(sid), ['wenfeng-novel'])
  await post({ session: sid, tone: 'office' })
  await settle()
  check('#7b switched to office skill', skillNames(sid), ['wenfeng-office'])
  await post({ session: sid, tone: 'off' })
  await settle()
  check('#7b skill removed when off', skillNames(sid), [])
  check('#7b prompt section removed too', sections(sid), [])
}

// #8 挂闸门失败（register 抛错）→ 必须保持全开，不能把工具藏起来
{
  const sid = 'sess-fail'
  registerFailsFor.add(sid)
  const agent = boot(sid)
  await post({ session: sid, tools: false })
  await settle()
  check('#8 nothing hidden', visibleNames(agent), ['read', 'web_search'])
  check('#8 no restriction applied', restrictions(sid), 0)
  // 修好之后（tools/change 触发重试）应该能正常关上
  registerFailsFor.delete(sid)
  for (const cb of listeners.get('tools/change') ?? []) cb()
  await settle()
  check('#8 gate applied after retry', visibleNames(agent), ['wenfeng_tools_on'])
}

// #9 回归：record.dispose()（插件被关 / 热重载）之后会话仍然能跑
{
  const sid = 'sess-unload'
  const agent = boot(sid)
  await post({ session: sid, tools: false })
  check('#9 gated', visibleNames(agent), ['wenfeng_tools_on'])
  for (const off of disposeFns.get(sid) ?? []) { try { off() } catch { /* 忽略 */ } }
  check('#9 gate tool removed', ownTools(sid), [])
  check('#9 restriction removed', restrictions(sid), 0)
  let crashed = null
  try { agent.ctx.tools.selectExecutor(agent) } catch (e) { crashed = e?.message }
  check('#9 selectExecutor after dispose', crashed, null)
  check('#9 executor is deployment default', agent.ctx.tools.selectExecutor(agent) === deploymentExecutor, true)
  check('#9 tools back', visibleNames(agent), ['read', 'web_search'])
}

// #10 回归：整个流程一次 setExecutor 都没调用
check('#10 setExecutor never called', setExecutorCalls, 0)

// #11 /check 诊断路由：不碰 selectExecutor，executor 缺席也能回答
{
  const sid = 'sess-check'
  boot(sid)
  await post({ session: sid, tools: false })
  scoped.set('sess-check', { executor: undefined }) // 模拟坏掉的状态
  const body = await get(`/api/wenfeng/check?session=${encodeURIComponent(sid)}`)
  ok('#11 check ok', body?.ok === true, JSON.stringify(body))
  check('#11 gate flag', body?.gate, true)
  check('#11 toolCount', body?.toolCount, 1)
  check('#11 tools', body?.tools, ['wenfeng_tools_on'])
  check('#11 no error', body?.error, null)
  scoped.delete('sess-check')
  await post({ session: sid, tools: true })
}

// #12 从 UI/接口把工具关掉再打开，往返稳定
{
  const sid = 'sess-toggle'
  const agent = boot(sid)
  for (let i = 0; i < 3; i += 1) {
    await post({ session: sid, tools: false })
    await settle()
    check(`#12 round ${i} off`, visibleNames(agent), ['wenfeng_tools_on'])
    await post({ session: sid, tools: true })
    await settle()
    check(`#12 round ${i} on`, visibleNames(agent), ['read', 'web_search'])
  }
  check('#12 restrictions cleared', restrictions(sid), 0)
  check('#12 own tools cleared', ownTools(sid), [])
}

// #13 「向用户提问」开关：关着时一个字都不提；开了才挂 wenfeng_ask + 提示词节
{
  const sid = 'sess-ask-off'
  const agent = boot(sid)
  // 选小说档，但 ask 默认关 → 没有任何 ask 工具，提示词里也没有 wenfeng_ask
  await post({ session: sid, tone: 'novel' })
  await settle()
  check('#13 default own tools (no ask)', ownTools(sid).includes('wenfeng_ask'), false)
  check('#13 default visible (no ask)', visibleNames(agent).includes('wenfeng_ask'), false)
  hasNot('#13 prompt silent when ask off', sectionText(sid, 'wenfeng:tone'), 'wenfeng_ask')
}

// #14 打开 ask（小说档）：wenfeng_ask 挂上，提示词多出那一节
{
  const sid = 'sess-ask-on'
  const agent = boot(sid)
  await post({ session: sid, tone: 'novel' })
  await settle()
  const before = sectionText(sid, 'wenfeng:tone')
  await post({ session: sid, ask: true })
  await settle()
  check('#14 ask on → own tool', ownTools(sid).includes('wenfeng_ask'), true)
  check('#14 ask on → visible', visibleNames(agent), ['read', 'web_search', 'wenfeng_deslop', 'wenfeng_ask'])
  const after = sectionText(sid, 'wenfeng:tone')
  has('#14 prompt mentions ask', after, 'wenfeng_ask')
  ok('#14 prompt grew', after.length > before.length, `${before.length} → ${after.length}`)
  // 关掉 ask → 工具和提示词节都撤掉
  await post({ session: sid, ask: false })
  await settle()
  check('#14 ask off → tool gone', ownTools(sid).includes('wenfeng_ask'), false)
  hasNot('#14 ask off → prompt silent', sectionText(sid, 'wenfeng:tone'), 'wenfeng_ask')
}

// #15 ask 要跟档位和工具闸门联动：没选档 / 工具被关时不挂
{
  const sid = 'sess-ask-link'
  boot(sid)
  await post({ session: sid, ask: true })            // 没选档
  await settle()
  check('#15 ask without tone → no ask tool', ownTools(sid).includes('wenfeng_ask'), false)
  await post({ session: sid, tone: 'novel' })
  await settle()
  check('#15 tone + ask → ask tool', ownTools(sid).includes('wenfeng_ask'), true)
  await post({ session: sid, tools: false })          // 工具被关
  await settle()
  check('#15 tools off → no ask tool', ownTools(sid).includes('wenfeng_ask'), false)
  await post({ session: sid, tools: true })
  await settle()
  check('#15 tools back on → ask tool back', ownTools(sid).includes('wenfeng_ask'), true)
}

// #16 ask 工具在没有 userQuestions 服务的环境里要优雅降级
{
  const sid = 'sess-ask-exec'
  const agent = boot(sid)
  await post({ session: sid, tone: 'novel', ask: true })
  await settle()
  const def = agent.ctx.tools.view(sid).visible.get('wenfeng_ask')
  ok('#16 ask executable', typeof def?.execute === 'function')
  const out = await def.execute({ questions: [{ id: 'q1', question: '主角接下来往哪走？', options: [{ label: '进城 (推荐)' }, { label: '上山' }] }] }, {})
  ok('#16 degrade text', typeof out?.text === 'string' && out.text.length > 0, out?.text)
  check('#16 no throw', out?.text?.includes('向用户提问'), true)
  const empty = await def.execute({ questions: [] }, {})
  ok('#16 empty questions handled', typeof empty?.text === 'string', empty?.text)
}
rmSync(dir, { recursive: true, force: true })
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
