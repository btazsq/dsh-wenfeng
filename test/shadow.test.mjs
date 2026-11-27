// shadow-v3 的行为测试：对照真实 ToolsService 语义搭的假 ctx。
//
// 三个关键回归点：
//   1. 精简之后**工具必须仍然可调用**（restrict 那一版把工具整个藏了，用户实测调不到）
//   2. 声明要真的变短（description 压成一句、parameters 里没有 description）
//   3. 全程一次 setExecutor 都不能调；record.dispose() 之后 selectExecutor(agent)
//      仍必须拿到部署默认 executor（旧 mute-v1 就是在这里崩的 —— 每一轮
//      turn/start 在 systemPrompt.assemble() 里抛 TOOL_EXECUTOR_UNAVAILABLE）
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// 必须在导入 lib/index.js **之前**设好：STATE_FILE 是模块加载时算的常量。
// 用静态 import 的话，它会被提升到赋值之前执行，测试就会写进真实的 state.json。
const dir = mkdtempSync(join(tmpdir(), 'wf3-'))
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

class ToolExecutorUnavailableError extends Error {
  constructor() {
    super('The selected tool executor is unavailable. Load an executor in this composition before running the agent.')
    this.code = 'TOOL_EXECUTOR_UNAVAILABLE'
  }
}

// ── 全局：模拟部署默认 executor（挂在 root scope 上）+ 全局工具表 ──
// 工具定义刻意写得很啰嗦，好让「精简」有东西可压。
const deploymentExecutor = {
  describe: (defs) => ({ schemas: defs.map((d) => ({ name: d.name })) }),
  execute: async () => ({ ok: true }),
}
const scoped = new Map() // scopeKey → { executor }（teardown 后 executor = undefined，record 留着）
let setExecutorCalls = 0

function verboseTool(name, result) {
  return {
    name,
    description: `${name} 的完整说明。这一段很长，里面有用法、注意事项、边界条件和一堆举例，目的是把上下文撑满，验证精简之后这些东西都会消失。Second sentence is also long and should be dropped.`,
    parameters: {
      type: 'object',
      title: `${name} 参数`,
      properties: {
        q: { type: 'string', title: '查询', description: '要查的东西，写清楚一点比较好' },
        n: { type: 'number', description: '返回几条' },
      },
      required: ['q'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
    },
    timeoutMs: 30_000,
    execute: async (args) => ({ text: `${result}:${args?.q}` }),
  }
}

const globals = new Map([
  ['read', verboseTool('read', 'read')],
  ['web_search', verboseTool('web_search', 'web_search')],
])

const listeners = new Map()
const server = { routes: [], register(r) { this.routes.push(r); return () => {} } }
const sectionsByAgent = new Map()
const ownToolsByAgent = new Map()

const rootRecord = { executor: deploymentExecutor }

function makeTools(sid) {
  return {
    // 精确复刻 dsh-tools/lib/index.js:477-508：inherited 要过每层 admits()；
    // own 层无条件覆盖 visible / registrations / knownNames。
    view(scope) {
      const own = ownToolsByAgent.get(sid) ?? new Map()
      const visible = new Map()
      const knownNames = new Set()
      const restrictableNames = new Set()
      const registrations = new Map()
      for (const [n, d] of globals) {
        knownNames.add(n)
        restrictableNames.add(n)
        visible.set(n, d)
        registrations.set(n, { definition: d })
      }
      for (const [n, reg] of own) {
        knownNames.add(n)
        visible.set(n, reg.definition)
        registrations.set(n, reg)
      }
      return { visible, knownNames, restrictableNames, registrations }
    },
    definitions(scope) { return [...this.view(scope).visible.values()] },
    // 真实 API 的 scope 来自 scopeOf(ctx)，调用方不传参；这里用 sid 闭包代替。
    register(def, options) {
      const own = ownToolsByAgent.get(sid) ?? new Map()
      ownToolsByAgent.set(sid, own)
      const reg = { definition: def, when: options?.when }
      own.set(def.name, reg)
      // 真实语义：ScopedLayers 的 onChange 会 emit tools/change（dsh-tools/lib/index.js:410-412）
      queueMicrotask(() => { for (const cb of listeners.get('tools/change') ?? []) cb() })
      return () => own.delete(def.name)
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
      for (const key of (scope === undefined ? [undefined] : [scope])) {
        record = scoped.get(key)
        if (record !== undefined) break
      }
      record ??= rootRecord
      if (record?.executor === undefined) throw new ToolExecutorUnavailableError()
      return record.executor
    },
    // 执行路径：pipeline 的 resolveExecution → executable() → registrations/visible
    async execute(name, args) {
      const view = this.view(sid)
      const tool = view.visible.get(name)
      if (!tool) throw new Error(`unknown tool ${name}`)
      return tool.execute(args, { name })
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
const visibleDefs = (agent) => agent.ctx.tools.definitions(agent)
const ownTools = (sid) => [...(ownToolsByAgent.get(sid)?.keys() ?? [])]
const sections = (sid) => [...(sectionsByAgent.get(sid)?.keys() ?? [])]
const countKeys = (value, key) => {
  let n = 0
  const walk = (v) => {
    if (Array.isArray(v)) { for (const x of v) walk(x); return }
    if (!v || typeof v !== 'object') return
    for (const [k, inner] of Object.entries(v)) {
      if (k === key) n += 1
      walk(inner)
    }
  }
  walk(value)
  return n
}

// #1 默认（完整）：声明保持原样，一个影子都没有
{
  const sid = 'sess-default'
  const agent = boot(sid)
  check('#1 visible', visibleNames(agent), ['read', 'web_search'])
  check('#1 own tools', ownTools(sid), [])
  check('#1 description intact', visibleDefs(agent)[0].description.startsWith('read 的完整说明'), true)
  ok('#1 params keep description', countKeys(visibleDefs(agent)[0].parameters, 'description') === 2)
  check('#1 sections', sections(sid), [])
}

// #2 切精简：声明被压短，但工具照样能调、结构信息一个不少
{
  const sid = 'sess-slim'
  const agent = boot(sid)
  const body = await post({ session: sid, tools: false })
  check('#2 echo', [body.tools, body.tone], [false, 'off'])
  check('#2 visible unchanged', visibleNames(agent), ['read', 'web_search'])
  check('#2 own tools are shadows', ownTools(sid), ['read', 'web_search'])

  const defs = visibleDefs(agent)
  const read = defs.find((d) => d.name === 'read')
  ok('#2 desc shortened', read.description.length <= 101, `len=${read.description.length} desc=${read.description}`)
  check('#2 desc has no second sentence', /Second sentence/.test(read.description), false)
  ok('#2 params descriptions dropped', countKeys(read.parameters, 'description') === 0)
  ok('#2 params titles dropped', countKeys(read.parameters, 'title') === 0)
  check('#2 params type kept', read.parameters.type, 'object')
  check('#2 params required kept', read.parameters.required, ['q'])
  check('#2 params property names kept', Object.keys(read.parameters.properties).sort(), ['n', 'q'])
  check('#2 params enum-ish type kept', read.parameters.properties.q.type, 'string')

  // 执行路径：影子必须把 execute 转发下来
  const result = await agent.ctx.tools.execute('read', { q: 'x' })
  check('#2 tool still executable', result, { text: 'read:x' })
  check('#2 output forwarded', typeof read.output?.render, 'function')
  check('#2 timeout forwarded', read.timeoutMs, 30000)

  check('#2 executor intact', agent.ctx.tools.selectExecutor(agent) === deploymentExecutor, true)
}

// #3 切回完整：影子撤干净，声明恢复原文
{
  const sid = 'sess-toggle'
  const agent = boot(sid)
  await post({ session: sid, tools: false })
  ok('#3 shadowed', ownTools(sid).length === 2)
  await post({ session: sid, tools: true })
  check('#3 own tools cleared', ownTools(sid), [])
  check('#3 description restored', visibleDefs(agent)[0].description.startsWith('read 的完整说明'), true)
  check('#3 visible', visibleNames(agent), ['read', 'web_search'])
}

// #4 精简状态下装了新工具（tools/change）→ 新工具也补上影子，且不会无限循环
{
  const sid = 'sess-change'
  const agent = boot(sid)
  await post({ session: sid, tools: false })
  globals.set('mcp__new__tool', verboseTool('mcp__new__tool', 'new'))
  for (const cb of listeners.get('tools/change') ?? []) cb()
  await settle()
  check('#4 new tool present', visibleNames(agent).includes('mcp__new__tool'), true)
  check('#4 new tool shadowed', ownTools(sid).includes('mcp__new__tool'), true)
  const def = visibleDefs(agent).find((d) => d.name === 'mcp__new__tool')
  ok('#4 new tool desc slim', !/Second sentence/.test(def.description))
  // 幂等：再触发一次不该重复叠影子
  for (const cb of listeners.get('tools/change') ?? []) cb()
  await settle()
  check('#4 idempotent', ownTools(sid).filter((n) => n === 'mcp__new__tool').length, 1)
  globals.delete('mcp__new__tool')
  for (const cb of listeners.get('tools/change') ?? []) cb()
  await settle()
  check('#4 removed tool shadow dropped', ownTools(sid).includes('mcp__new__tool'), false)
}

// #5 run_code 是保留名：跳过它，不尝试注册（否则 register() 直接抛）
{
  const sid = 'sess-run'
  globals.set('run_code', verboseTool('run_code', 'rc'))
  const agent = boot(sid)
  await post({ session: sid, tools: false })
  check('#5 run_code visible', visibleNames(agent).includes('run_code'), true)
  check('#5 run_code not shadowed', ownTools(sid).includes('run_code'), false)
  check('#5 others still shadowed', ownTools(sid).sort(), ['read', 'web_search'])
  globals.delete('run_code')
}

// #6 文风 + 精简：提示词节在，确定性工具也挂得上、也走影子
{
  const sid = 'sess-tone'
  const agent = boot(sid)
  await post({ session: sid, tools: false, tone: 'fish-tone' })
  await settle()
  check('#6 sections', sections(sid), ['wenfeng:tone'])
  check('#6 own tools include tone tool', ownTools(sid).includes('wenfeng_tone'), true)
  check('#6 tone tool visible', visibleNames(agent).includes('wenfeng_tone'), true)
  const tone = agent.ctx.tools.view(sid).visible.get('wenfeng_tone')
  check('#6 tone tool executable', typeof tone.execute, 'function')
  // 切完整之后文风提示词还在，只是定义恢复原文
  await post({ session: sid, tools: true })
  await settle()
  check('#6 sections after restore', sections(sid), ['wenfeng:tone'])
  check('#6 tone tool still there', ownTools(sid), ['wenfeng_tone'])
}

// #7 回归：record.dispose()（插件被关 / 热重载）之后会话仍然能跑，影子全撤
{
  const sid = 'sess-unload'
  const agent = boot(sid)
  await post({ session: sid, tools: false })
  ok('#7 shadowed', ownTools(sid).length >= 2)
  for (const off of disposeFns.get(sid) ?? []) { try { off() } catch { /* 忽略 */ } }
  check('#7 shadows lifted', ownTools(sid), [])
  let crashed = null
  try { agent.ctx.tools.selectExecutor(agent) } catch (e) { crashed = e?.message }
  check('#7 selectExecutor after dispose', crashed, null)
  check('#7 executor is deployment default', agent.ctx.tools.selectExecutor(agent) === deploymentExecutor, true)
  check('#7 declarations restored', visibleDefs(agent)[0].description.startsWith('read 的完整说明'), true)
}

// #8 回归：整个流程一次 setExecutor 都没调用
check('#8 setExecutor never called', setExecutorCalls, 0)

// #9 /check 诊断路由：不碰 selectExecutor，executor 缺席也能回答
{
  const sid = 'sess-check'
  boot(sid)
  await post({ session: sid, tools: false })
  scoped.set('sess-check', { executor: undefined }) // 模拟坏掉的状态
  const body = await get(`/api/wenfeng/check?session=${encodeURIComponent(sid)}`)
  ok('#9 check ok', body?.ok === true, JSON.stringify(body))
  check('#9 slim flag', body?.slim, true)
  check('#9 shadowCount', body?.shadowCount, 2)
  check('#9 toolCount', body?.toolCount, 2)
  check('#9 no error', body?.error, null)
  scoped.delete('sess-check')
  await post({ session: sid, tools: true })
}

// #10 幂等：连点两次精简不会重复注册
{
  const sid = 'sess-idem'
  boot(sid)
  await post({ session: sid, tools: false })
  await post({ session: sid, tools: false })
  await settle()
  check('#10 one shadow per tool', ownTools(sid), ['read', 'web_search'])
}

// #11 回归：参数名恰好叫 `description` / `title` 时不能被当成注解删掉。
//
// 之前的实现把 schema 里所有 `description` 键无脑删掉，结果 `properties.description`
// 这个**真实参数**被整条删除，而 `required: ["description"]` 还留着 —— 模型会看到
// 一个没有定义却必填的参数。受害工具实测有 pwsh / create_skill / subagent /
// subagent_fork / workflow。这里用一个同形状的工具锁住这个行为。
{
  globals.set('pwsh', {
    name: 'pwsh',
    description: 'Run a PowerShell command. 后面还有很长一段说明会被砍掉。',
    parameters: {
      type: 'object',
      title: '参数',
      properties: {
        description: { type: 'string', description: '命令的用途说明' },
        command: { type: 'string', description: '要执行的命令' },
        title: { type: 'string', description: '标题，测试 properties 里叫 title 也不许删' },
      },
      required: ['description', 'command'],
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: () => [] },
    execute: async () => ({ text: 'ok' }),
  })
  const sid = 'sess-desc-param'
  const agent = boot(sid)
  await post({ session: sid, tools: false })
  await settle()
  const shadow = agent.ctx.tools.view(sid).visible.get('pwsh')
  const props = Object.keys(shadow?.parameters?.properties ?? {})
  check('#11 properties named description survives', props.includes('description'), true)
  check('#11 properties named title survives', props.includes('title'), true)
  check('#11 required preserved', shadow?.parameters?.required, ['description', 'command'])
  // 但真正的注解要删干净：properties.description 是个参数名（要留），它里面的
  // `description` 注解（要删）—— 所以全树 `description` 键应恰好只剩 1 个（那个参数名）
  check('#11 only the param name remains', countKeys(shadow?.parameters, 'description'), 1)
  check('#11 param annotation gone', shadow?.parameters?.properties?.description?.description, undefined)
  check('#11 command annotation gone', shadow?.parameters?.properties?.command?.description, undefined)
  check('#11 parameters title dropped', shadow?.parameters?.title, undefined)
  // 影子仍然可执行
  check('#11 still executable', await agent.ctx.tools.execute('pwsh', {}), { text: 'ok' })
  await post({ session: sid, tools: true })
  globals.delete('pwsh')
}

// #12 回归：插件自己注册的 `wenfeng_tone` 也必须受工具定义语句开关管。
//
// 它挂在 agent 的 own scope 上，而 syncShadows 只遍历 inherited 名单，所以它
// 拿不到通用影子。之前就漏了：切到精简后它 490 字的描述原样进了上下文。
{
  const sid = 'sess-tone-slim'
  const agent = boot(sid)
  await post({ session: sid, tools: false, tone: 'fish-tone' })
  await settle()
  const slim = agent.ctx.tools.view(sid).visible.get('wenfeng_tone')
  ok('#12 tone tool present', Boolean(slim))
  ok('#12 tone description slimmed', String(slim?.description ?? '').length <= 101, `len=${slim?.description?.length}`)
  check('#12 tone params have no annotations', countKeys(slim?.parameters, 'description'), 0)
  check('#12 tone params keep structure', Object.keys(slim?.parameters?.properties ?? {}), ['text', 'strength', 'seed', 'format', 'protect'])
  check('#12 tone still executable', typeof slim?.execute, 'function')
  // 切回完整：描述恢复长文
  await post({ session: sid, tools: true })
  await settle()
  const full = agent.ctx.tools.view(sid).visible.get('wenfeng_tone')
  ok('#12 tone description restored', String(full?.description ?? '').length > 200, `len=${full?.description?.length}`)
}

rmSync(dir, { recursive: true, force: true })
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
