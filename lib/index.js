/**
 * dsh-wenfeng —— 在对话框里改文风，顺带管住工具调用
 *
 * 两件事：
 *   1. 工具调用开关（默认开）。关掉之后，这个会话里**只剩一个工具**能用：
 *      「工具定义开启」（`wenfeng_tools_on`）。模型调用它，就把本会话的工具
 *      调用重新打开，其余工具一次性全部回来。
 *   2. 去 AI 味优化器。两档：**办公文档**（公文 / 报告 / 总结 / 方案）和
 *      **小说**（网文 / 短篇）。每档都是「系统提示词里挂一节 + 一个确定性
 *      工具 + 一组可调参数」：提示词让模型自己就那么写，工具把已经写好的话
 *      做一遍机械清理并给出体检清单。
 *
 * 规则从两个公开工程蒸馏而来（不是照抄，是取它们的统计结论和检查项）：
 *   - 公文：larashero3-dotcom/lieflat-gongwen（102 万字公话语料统计）
 *           Liuxiangjian-ai/official-document-skill（humanizer 二次审稿七查）
 *   - 小说：zenstory-ai/oh-story-claudecode 的 story-deslop（三层诊断）
 *   - 通用：ai-zixun/humanizer-zh（中文去 AI 味八条）
 * 引擎实现在 ./deslop.js，这里只管「按会话挂上去」和「参数存哪儿」。
 *
 * 状态按会话存在 state.json 里，设置页/输入框里的面板都读写它。
 *
 * ── 「关掉后只剩一个工具」是怎么做到的 ─────────────────────────────
 * `tools.restrict({ allow: [] })` 作用在 `view()` 的 **inherited 层**上
 * （dsh-tools/lib/index.js:477-508）：`admits()` 对空 allow 一律返回 false，
 * 于是 global + 祖先层的工具统统从 `visible` 里消失，模型连声明都收不到。
 *
 * 但 own 层是例外 —— `view()` 里 own 层的循环**不看 admits**，注册了就可见
 * （:497-501）。所以把开关工具注册在 agent 自己的 scope 上，它就正好是
 * restriction 唯一漏掉的那个：隐藏别的，留下自己。这不需要碰 executor，
 * restriction 的 teardown 只是从 layer 上摘掉一条过滤器，不会留下空 record。
 *
 * 失败兜底：开关工具**先注册、后上 restriction**。万一 register 抛错（名字被
 * 占、schema 不合法），就整段放弃静默 —— 宁可工具全开着，也不能出现「全藏了
 * 又没有任何办法打开」的死局。restriction 抛错时同样把开关工具撤掉。
 *
 * ── 为什么不用 tools.setExecutor() ───────────────────────────────────
 * 前一版（REV='mute-v1'）给 agent scope 塞了一个 describe() 返回空 schemas 的
 * executor，那是唯一能连 own-scope 工具一起盖住的办法，但 DSH 的语义让它成了
 * 一颗定时炸弹：
 *
 *   - `ToolsService.setExecutor` 的 effect teardown 是 `record.executor = void 0`，
 *     record 本身留在 `scoped` Map 里（dsh-tools/lib/index.js:598-618）。
 *   - `selectExecutor(scope)` 沿 scope 链找到**第一个**存在的 record 就 break，
 *     然后读它的 `.executor`；拿到 undefined 并不继续往父层找，而是直接抛
 *     `ToolExecutorUnavailableError`（:624-634，types/executor.js:13-18）。
 *   - 工具声明只有一处产生：ToolsService 构造函数里的
 *     `systemPrompt.tools(... => selectExecutor(scope).describe(...))`（:418-424）。
 *     provider 抛异常会把整个 `systemPrompt.assemble()` 打断
 *     （dsh-system-prompt/lib/index.js:358-413）。
 *
 * 结果：插件被关掉 / 热重载 / 会话重挂时，mute executor 一拆，那个空 record
 * 就永久遮蔽了部署默认 executor，之后每一轮 turn/start 都在装配阶段抛
 * 「The selected tool executor is unavailable」，会话彻底卡死。真实事故见
 * session-5a29d4eb-...：turn 3 与 turn 4 在 turn/start 后立刻 error。
 *
 * ── 一条硬规则：工具定义一个字都不改 ────────────────────────────────
 * 本插件只有两种状态：**全部工具、原样定义**，或者**只剩一个口子**。
 * 绝不去瘦身 / 改写 / 摘注解 / 压缩任何既有工具的 description 或 parameters ——
 * 哪怕是「只是让它短一点」也不行。工具定义要么是原装的，要么这个工具不在。
 *
 * 曾经试过一版「影子注册」：在 own scope 里注册同名工具，把 description 压成
 * 一句话、参数注解摘掉，执行仍转发给原实现。实测能把 80 个工具的声明从
 * 74.5KB 压到 25.7KB，但它解决不了真正的问题（压声明并不阻止模型调用），
 * 而且一旦瘦身逻辑有 bug（当时确实把名叫 `description` 的**参数**当注解删了），
 * 模型就会拿到一份残破的 schema。既然目标只是「别调工具」，就直接把工具收走，
 * 不要在定义本身上动手脚。
 */

import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { applyDeslop, lintText, normalizePunct, defaultRules, ruleGroups, MODES as DESLOP_MODES, STRENGTHS } from './deslop.js'
import { buildPrompt, paramMeta, defaultParams, normalizeParams } from './prompt.js'
import { buildSkill, SKILL_INFO } from './skill.js'

export const name = 'dsh-wenfeng'

const HERE = dirname(fileURLToPath(import.meta.url))
const STATE_FILE = process.env.DSH_WENFENG_STATE || join(HERE, '..', 'state.json')

const TONE_SECTION = 'wenfeng:tone'
const TONE_SECTION_ORDER = 921
// 热更新/重装时用来查面板拿到的到底是不是新代码
const REV = 'deslop-v8'

/*
 * ── 「创作模式」系统提示词瘦身 ──────────────────────────────────────
 *
 * 问题：DSH 自带的系统提示词有大量「办公 / 工作管理」条目（计划模式、AgentTeams、
 * 交付物文件引用、各种工具的长篇用法说明）。写小说时这些全是噪声，把创作的注意力
 * 和上下文预算都挤掉了。
 *
 * 做法：**不改、不删**任何原有提示词。只在小说档打开时，往宿主提供的
 * `system-prompt/assemble` 瀑布钩子里后置插一段：调用 next() 拿到装配结果，
 * 按名字过滤掉一批「办公向」section，再补一段创作向的 context。
 *
 * 关键点：
 *   - 钩子用 `record.disposePrompt` 之外的独立 disposer（disposeAssemble），
 *     关档位/卸载插件时摘掉这个监听，装配就回到 DSH 原样 → 原提示词自动恢复。
 *   - 只在 **novel** 档屏蔽；office 档本身就是办公场景，屏蔽办公提示反而有害。
 *   - 只按名字过滤，不认识的新 section 一律保留（宁多留、不乱删）。
 */
const ASSEMBLE_EVENT = 'system-prompt/assemble'

// 小说档要屏蔽的 section 名单（精确名 + 前缀匹配两类）。
const CRAFT_MASK_EXACT = new Set([
  'plan:policy',                 // 计划模式那套「先出计划再执行」
  'team:policy',                 // AgentTeams 协作约定
  'ui:deliverable-file-references', // 交付物文件引用规范
  'mcp-resource-servers',        // MCP 资源服务器说明
  'tool:apply_patch',            // 打补丁式改代码
  'tool:goal',                   // 长任务目标持久化
  'tool:schedule',               // 定时任务
  'tool:session-query',          // 会话查询
  'tool:jobs',                   // 后台作业
  'tool:pty',                    // 伪终端
  'tool:pty-panel',
  'tool:ralph',                  // 自动续跑
])
// 前缀匹配：工具/子代理/工作流/MCP 之类的办公工具用法说明。
const CRAFT_MASK_PREFIX = [
  'mcp:',        // mcp:${server}
  'tool:workflow',
]

/** 这个 section 名字在小说档里要不要屏蔽。 */
function isOfficeNoise(name) {
  if (typeof name !== 'string') return false
  if (CRAFT_MASK_EXACT.has(name)) return true
  return CRAFT_MASK_PREFIX.some((p) => name.startsWith(p))
}

// 小说档补进去的一段创作向提醒（塞在装配结果末尾，不和原有 section 抢位置）。
const CRAFT_CONTEXT_NAME = 'wenfeng:craft-mode'
const CRAFT_CONTEXT_TEXT = `当前处于「小说 / 网文创作」模式。写作以外的工作管理、计划编排、团队协作、交付物规范这类说明本条会话不需要，已被临时收起（不是删除，退出创作模式即恢复）。把注意力放在写正文上：先制造感觉，再谈别的。`

/* ───────────────────── 档位（下拉里的选项） ───────────────────── */

/**
 * 哪几档可选用。提示词不写在这里 —— 它由 ./prompt.js 按「档位 + 参数 + 检查项」
 * 现场组装，见 promptFor()。这里只留下拉要用的标签。
 */
const MODES = DESLOP_MODES

function toneOptions() {
  return [
    { id: 'off', label: '默认（不加料）', labelEn: 'Default (plain)' },
    { id: 'office', label: DESLOP_MODES.office.label, labelEn: DESLOP_MODES.office.labelEn, hint: DESLOP_MODES.office.hint },
    { id: 'novel', label: DESLOP_MODES.novel.label, labelEn: DESLOP_MODES.novel.labelEn, hint: DESLOP_MODES.novel.hint },
  ]
}

/* ───────────────────────── 每个会话的参数 ───────────────────────── */

const STRENGTH_IDS = Object.keys(STRENGTHS) // light / normal / max

const DEFAULTS = {
  tools: true,
  tone: 'off',
  // 「创作中向用户提问」开关：默认关。关着时不注册提问工具、提示词里也一个字不提；
  // 开了（且选了档位、工具调用没关）才挂 wenfeng_ask。
  ask: false,
  deslop: { strength: 'normal', punct: true, rules: { office: {}, novel: {} }, params: { office: {}, novel: {} } },
}

/** 参数规整：只认认识的键，别的（比如旧版本的字段）一律丢掉。 */
function normalizeDeslop(raw) {
  const out = {
    strength: 'normal',
    punct: true,
    rules: { office: {}, novel: {} },
    params: { office: defaultParams('office'), novel: defaultParams('novel') },
  }
  if (!raw || typeof raw !== 'object') return out
  if (STRENGTH_IDS.includes(raw.strength)) out.strength = raw.strength
  if (typeof raw.punct === 'boolean') out.punct = raw.punct
  // 参数按档位分桶：同一档的取值不会被另一档覆盖，切回来还在。
  for (const mode of ['office', 'novel']) {
    out.params[mode] = normalizeParams(mode, raw.params?.[mode])
  }
  for (const mode of ['office', 'novel']) {
    const bucket = raw.rules && typeof raw.rules === 'object' ? raw.rules[mode] : null
    if (!bucket || typeof bucket !== 'object') continue
    const known = defaultRules(mode)
    for (const id of Object.keys(known)) {
      if (typeof bucket[id] === 'boolean') out.rules[mode][id] = bucket[id]
    }
  }
  return out
}

function normalize(raw) {
  const out = { tools: true, tone: 'off', ask: false, deslop: normalizeDeslop(raw?.deslop) }
  if (typeof raw?.tools === 'boolean') out.tools = raw.tools
  if (typeof raw?.tone === 'string' && (raw.tone === 'off' || MODES[raw.tone])) out.tone = raw.tone
  if (typeof raw?.ask === 'boolean') out.ask = raw.ask
  return out
}

/** 内存里的那一份：sessionId → { tools, tone, deslop } */
const sessions = new Map()

function loadState() {
  // 热重载时模块里的 Map 还留着上一份，不先清空就会把磁盘上已经删掉的会话
  // 又在下次 saveState 里写回来（改完 state.json 重载一次全部复活）。
  sessions.clear()
  let raw = null
  try { raw = JSON.parse(readFileSync(STATE_FILE, 'utf8')) } catch { raw = null }
  const table = raw?.sessions && typeof raw.sessions === 'object' ? raw.sessions : raw
  if (!table || typeof table !== 'object') return
  for (const [sid, value] of Object.entries(table)) {
    if (!sid || sid === 'sessions') continue
    sessions.set(sid, normalize(value))
  }
}

function saveState() {
  const payload = { version: 2, sessions: Object.fromEntries([...sessions.entries()]) }
  mkdirSync(dirname(STATE_FILE), { recursive: true })
  writeFileSync(STATE_FILE + '.tmp', JSON.stringify(payload, null, 2) + '\n')
  renameSync(STATE_FILE + '.tmp', STATE_FILE)
}

/** 读某个会话的状态；没有就返回默认值（不写盘）。 */
function stateOf(sid) {
  const found = sid ? sessions.get(sid) : null
  return normalize(found ?? {})
}

/**
 * 改某个会话的状态。返回合并后的新状态。
 * 只认真正给了值的字段 —— 展开一个 tools: undefined 会把已有的 true/false 盖回默认值，
 * 于是「只切文风」的请求会顺手把工具重新打开。
 */
function patchState(sid, patch) {
  const clean = {}
  if (typeof patch?.tools === 'boolean') clean.tools = patch.tools
  if (typeof patch?.tone === 'string') clean.tone = patch.tone
  if (typeof patch?.ask === 'boolean') clean.ask = patch.ask
  if (patch?.deslop && typeof patch.deslop === 'object') {
    // 深合并：面板一次只改一个开关，不能把别的开关一起冲掉。
    const cur = stateOf(sid).deslop
    const next = {
      ...cur,
      rules: { office: { ...cur.rules.office }, novel: { ...cur.rules.novel } },
      params: { office: { ...cur.params.office }, novel: { ...cur.params.novel } },
    }
    if (patch.deslop.strength !== undefined) next.strength = patch.deslop.strength
    if (patch.deslop.punct !== undefined) next.punct = patch.deslop.punct
    // 面板改参数时只传变了的那一档，所以这里逐档合并，别的档原样留着。
    if (patch.deslop.params && typeof patch.deslop.params === 'object') {
      for (const mode of ['office', 'novel']) {
        const bucket = patch.deslop.params[mode]
        if (!bucket || typeof bucket !== 'object') continue
        Object.assign(next.params[mode], bucket)
      }
    }
    if (patch.deslop.rules && typeof patch.deslop.rules === 'object') {
      for (const mode of ['office', 'novel']) {
        const bucket = patch.deslop.rules[mode]
        if (!bucket || typeof bucket !== 'object') continue
        Object.assign(next.rules[mode], bucket)
      }
    }
    clean.deslop = next
  }
  const next = normalize({ ...stateOf(sid), ...clean })
  if (sid) {
    sessions.set(sid, next)
    try { saveState() } catch { /* 写盘失败不影响这次生效 */ }
  }
  return next
}

/* ─────────────────── 工具调用闸门（关掉时只留一个口子） ─────────────────── */

/**
 * 关掉工具调用时唯一还能用的工具。
 *
 * 它注册在 agent 自己的 scope 上 —— `view()` 的 own 层循环不看 `admits()`
 * （dsh-tools/lib/index.js:497-501），所以 `restrict({ allow: [] })` 把 inherited
 * 全部藏起来时，它正好留下来。调用它就把本会话的 `tools` 置回 true，
 * 闸门自己连同 restriction 一起拆掉。
 */
const TOOL_ON_NAME = 'wenfeng_tools_on'

const TOOL_ON_DESCRIPTION = `把工具调用重新打开。调用后本会话的全部工具立刻可用。
只有用户明确要求恢复工具时才调用（「恢复工具」「把工具打开」「你直接用工具吧」）。`

function toolsOnTool(record) {
  return {
    name: TOOL_ON_NAME,
    description: TOOL_ON_DESCRIPTION,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'text'],
        properties: { ok: { type: 'boolean' }, text: { type: 'string' } },
      },
      render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
    },
    execute: async () => {
      try {
        patchState(record.sid, { tools: true })
        // 顺序要紧：先把状态改成「开」，再让 sync() 拆掉闸门。若先拆闸门，
        // 中间会有一瞬（同步执行，实际不会）出现「已经没有 restriction 但状态
        // 还写着关」这种自相矛盾的组合。
        applyToSession(record.sid)
        return { ok: true, text: '工具调用已重新打开，这个会话的工具全部可用。' }
      } catch (error) {
        return { ok: false, text: `打开工具调用失败：${error?.message ?? error}` }
      }
    },
  }
}

/** 拆闸门：先撤 restriction（工具回来），再撤口子工具（它已经没用了）。 */
function clearGate(record) {
  const gate = record.gate
  if (!gate) return
  record.gate = null
  try { gate.restrictionDispose?.() } catch { /* 已经走了 */ }
  try { gate.toolDispose?.() } catch { /* 已经走了 */ }
}

/**
 * 上闸门：**先挂口子，后上 restriction**。
 *
 * 反过来就是死局 —— restriction 生效后如果口子挂不上，模型手里一个工具都没有，
 * 而「打开工具」这件事本身也需要工具调用，这个会话就再也回不来了。
 * 所以两步里任何一步失败都退回「全开」。
 */
function attachGate(record, live) {
  const tools = live?.ctx?.tools
  if (!tools || typeof tools.register !== 'function' || typeof tools.restrict !== 'function') return false
  let toolDispose
  try {
    toolDispose = tools.register(toolsOnTool(record))
  } catch {
    return false // 口子都挂不上，就别关
  }
  let restrictionDispose
  try {
    // allow: [] —— 空集合让 inherited 的每个名字都不 admits（:392-395），
    // 等于全部隐藏；own 层的口子不受影响。
    restrictionDispose = tools.restrict({ allow: [] })
  } catch {
    try { toolDispose?.() } catch { /* 忽略 */ }
    return false
  }
  record.gate = { toolDispose, restrictionDispose }
  return true
}

/* ───────────────────────── 每个会话的挂载 ───────────────────────── */

const attached = new Map() // sessionId → 记录
let rootCtx = null
// root ctx 没 inject agents，直接摸 ctx.agents 会抛 "cannot get property without inject"。
// 这里把真正带 agents 能力的 ctx 记下来给诊断路由用。
let agentsCtx = null
// 同理：要 root.inject(['skills']) 之后才能摸 ctx.skills。没 inject 的 ctx 上
// 取 ctx.skills 会抛 "cannot get property without inject"。
let skillsCtx = null
let resyncTimer = null

function sessionIdOf(agent) {
  return agent?.id ?? agent?.sessionId ?? agent?.session?.id
}

/** 该会话现在的「有效」设置。 */
function effective(sid) {
  return stateOf(sid)
}

/**
 * 这一档的系统提示词：模板 + 参数 + 当前开着的检查项，现场拼。
 *
 * 为什么参数要进提示词而不是只进工具：用户要的是「让模型一开始就别那么写」，
 * 工具只能改已经写出来的。所以面板上每个参数都对应提示词里的一句话。
 *
 * 关掉的检查项也不再要求模型自查 —— 关了还提示，等于没关。
 */
function promptFor(state) {
  const mode = MODES[state.tone]
  if (!mode) return null
  const strength = state.deslop?.strength ?? 'normal'
  const groups = ruleGroups(state.tone)
  const on = groups.filter((g) => state.deslop?.rules?.[state.tone]?.[g.id] !== false)
  return buildPrompt(state.tone, state.deslop?.params?.[state.tone] ?? {}, {
    strength,
    rules: on.map((g) => g.id),
    ruleLabels: groups,
    // 提示词里只放「去加载哪个技能」，技能正文由 skills.register() 提供。
    // 工具调用关着时 `skill` 工具也被闸门藏了，这时再叫人去加载就是空指路，
    // 所以那一节跟着 tools 一起消失。
    skill: state.tools ? SKILL_INFO[state.tone] ?? null : null,
    // 「向用户提问」开着才把那一节写进提示词 —— 关着时一个字都不提，
    // 不占上下文，也不让模型以为可以叫人。
    ask: state.ask === true && state.tools !== false,
  })
}

/** 这个 ctx 上能不能注册技能（服务名不在注入链上时会抛，提前试一下）。 */
function canRegisterSkill(ctx) {
  if (!ctx) return false
  try { return Boolean(ctx.skills && typeof ctx.skills.register === 'function') } catch { return false }
}

/**
 * 全局兜底那一份按引用计数活着。
 *
 * 同一个技能名在一个层里「先到先得」，后来者拿到的是空 disposer。如果两个会话
 * 都退到全局挂，A 关档位时把自己的那份摘掉，B 就没了 —— 所以全局这份必须计数，
 * 最后一个用的人走了才真摘。
 */
const globalSkills = new Map() // name → { def, count, dispose }

function holdGlobalSkill(def) {
  const found = globalSkills.get(def.name)
  if (found) {
    found.count += 1
    // 正文是固定的，但描述/使用时机改过就不算同一份了
    if (found.def.description !== def.description || found.def.content !== def.content) {
      try { found.dispose?.() } catch { /* 忽略 */ }
      found.def = def
      // 必须走 skillsCtx：rootCtx 的 inject 链上没有 skills，直接取会抛
      // 「cannot get property "skills" without inject」。
      found.dispose = skillsCtx.skills.register(def)
    }
    let released = false
    return () => {
      if (released) return
      released = true
      found.count -= 1
      if (found.count > 0) return
      try { found.dispose?.() } catch { /* 忽略 */ }
      globalSkills.delete(def.name)
    }
  }
  const dispose = skillsCtx.skills.register(def)
  const entry = { def, count: 1, dispose }
  globalSkills.set(def.name, entry)
  let released = false
  return () => {
    if (released) return
    released = true
    entry.count -= 1
    if (entry.count > 0) return
    try { entry.dispose?.() } catch { /* 忽略 */ }
    globalSkills.delete(def.name)
  }
}

/**
 * 把技能挂到会话上，返回 disposer（挂不上返回 null）。
 *
 * 优先挂 agent 自己的 scope：只有开了这一档的会话能在技能目录里看见它。
 * 那个 scope 上够不到 skills 服务时（agent-loop 的 inject 列表里没有 skills，
 * 能不能解析取决于上层谁提供了它），退回全局挂一份 —— 技能正文不含会话参数
 * （buildSkill(mode) 无状态），全局挂也不串味，代价只是 tone 关掉后目录里
 * 还留着一条，模型不加载就无影响。
 */
function registerSkill(live, def) {
  if (canRegisterSkill(live?.ctx)) {
    try { return live.ctx.skills.register(def) } catch { /* 落到下面全局那档 */ }
  }
  if (canRegisterSkill(skillsCtx)) {
    try { return holdGlobalSkill(def) } catch { /* 那就真挂不上了 */ }
  }
  return null
}

/**
 * 在小说档给宿主挂一个 `system-prompt/assemble` 瀑布后置钩子：调用 next()
 * 拿到装配结果后，按名字过滤掉办公向 section，并补一段创作向 context。
 *
 * 返回 disposer；挂不上（ctx 不对、事件不可用）返回 null。
 *
 * 注意：这是瀑布，不是「注册 section」。我们**不新增也不替换**任何原有 section，
 * 只在装配结果的副本上做过滤 —— 摘掉钩子，DSH 就回到原样，原提示词从未被改过。
 */
function attachCraftAssemble(live) {
  const ctx = live?.ctx
  if (!ctx || typeof ctx.on !== 'function') return null
  try {
    const off = ctx.on(ASSEMBLE_EVENT, async (_assembly, _context, next) => {
      const assembly = await next()
      try {
        if (!assembly || typeof assembly !== 'object') return assembly
        if (Array.isArray(assembly.sections)) {
          assembly.sections = assembly.sections.filter((s) => !isOfficeNoise(s?.name))
        }
        if (Array.isArray(assembly.contexts)) {
          assembly.contexts = assembly.contexts.filter((c) => c?.name !== CRAFT_CONTEXT_NAME)
          assembly.contexts.push({ name: CRAFT_CONTEXT_NAME, text: CRAFT_CONTEXT_TEXT, interpolate: false })
        }
      } catch { /* 装配结构认不出来就原样放行，别把宿主搞崩 */ }
      return assembly
    }, { prepend: false })
    return typeof off === 'function' ? off : null
  } catch {
    return null
  }
}

function createRecord(agent, sid) {
  const record = {
    agent,
    sid,
    // 关掉工具调用时挂的那套东西：{ toolDispose, restrictionDispose }
    gate: null,
    // 防重入：register/restrict 都会触发 tools/change，而 tools/change 又会回来同步
    syncing: false,
    disposePrompt: null,
    disposeTool: null,
    // 小说档「提示词瘦身」的瀑布钩子 disposer（和文风提示词各自独立）
    disposeAssemble: null,
    // 当前钩子是按「小说瘦身」挂的还是没挂（'craft' | 'none'）
    assembleOn: 'none',
    // 当前挂着的提示词/工具是按什么形态注册的。光看 dispose 是否存在不够 ——
    // 重新挂的时候新旧两个都会在。
    toneToolKey: 'none',
    promptKey: '',
    // 技能也是按档位挂：off 不挂，换档先摘旧的再挂新的
    skillKey: 'none',
    disposeSkill: null,
    // 「向用户提问」工具的挂载状态（和 toneToolKey 同一套路）
    askToolKey: 'none',
    disposeAsk: null,
    tone: 'off',
    dead: false,
    dispose() {
      if (record.dead) return
      record.dead = true
      clearGate(record)
      for (const fn of [record.disposePrompt, record.disposeTool, record.disposeSkill, record.disposeAssemble, record.disposeAsk]) {
        try { fn?.() } catch { /* 已经走了 */ }
      }
      record.disposePrompt = record.disposeTool = record.disposeSkill = record.disposeAssemble = record.disposeAsk = null
      record.assembleOn = 'none'
      attached.delete(sid)
    },
    sync() {
      if (record.dead || record.syncing) return
      const state = effective(sid)
      // 会话被重新挂载时 record.agent 会换成新的 ctx，这里必须用 record.agent：
      // 用闭包里的旧 agent 会把注册装到已经死掉的 scope 上。
      const live = record.agent ?? agent
      record.syncing = true
      try {
        // 1. 工具调用闸门：关 → 只留一个「打开」工具；开 → 全部回来
        //
        // attachGate 内部保证「先挂口子、再上 restriction」，任何一步失败都会
        // 整体退回全开；失败时不记 gate，scheduleResync 会在下一次 tools/change
        // 时再试一遍。
        if (state.tools) clearGate(record)
        else if (!record.gate) attachGate(record, live)
      } catch { /* 单个会话出错不影响别人 */ } finally {
        record.syncing = false
      }

      // 2. 文风提示词：跟着 tone + 强度 + 参数 + 开关的检查项走。
      //
      // promptKey 必须把**所有影响提示词正文的东西**都编进去，否则改了参数
      // 但 key 没变，宿主就不会重挂，模型还在用旧提示词（这条踩过）。
      const prompt = promptFor(state)
      const promptKey = prompt
        ? `${state.tone}:${state.deslop?.strength ?? 'normal'}:${state.tools ? 'on' : 'off'}:${state.ask === true ? 'ask' : 'noask'}:${JSON.stringify(state.deslop?.params?.[state.tone] ?? {})}:${JSON.stringify(state.deslop?.rules?.[state.tone] ?? {})}`
        : 'off'
      if (record.promptKey !== promptKey) {
        try { record.disposePrompt?.() } catch { /* 忽略 */ }
        record.disposePrompt = null
        record.promptKey = promptKey
        record.tone = state.tone
        if (prompt) {
          try {
            record.disposePrompt = live.ctx.systemPrompt.section({
              name: TONE_SECTION,
              order: TONE_SECTION_ORDER,
              text: prompt,
            })
          } catch { record.disposePrompt = null }
        }
      }

      // 2.5 小说档提示词瘦身：挂/摘 system-prompt/assemble 瀑布钩子。
      //
      // 只有 novel 档才屏蔽办公向提示；其它档（off / office）一律摘掉钩子，
      // 装配完全回到 DSH 原样。钩子挂在 live.ctx 上 —— scope-filtered，只影响
      // 这个会话。失败就静默跳过（瘦身是增强，不是必需），不影响主功能。
      const wantCraft = state.tone === 'novel'
      const craftKey = wantCraft ? 'craft' : 'none'
      if (record.assembleOn !== craftKey) {
        try { record.disposeAssemble?.() } catch { /* 忽略 */ }
        record.disposeAssemble = null
        record.assembleOn = 'none'
        if (wantCraft) {
          record.disposeAssemble = attachCraftAssemble(live)
          // 挂不上就不记 craft，下次 sync 再试
          record.assembleOn = record.disposeAssemble ? 'craft' : 'none'
        }
      }

      // 2.6 技能：跟着档位挂。提示词里那一节是常驻摘要，技能是模型主动加载的
      // 深度手册。关档位就摘掉，不留在目录里占位。
      //
      // 工具调用关着时也不挂：`skill` 工具本身被闸门藏了，目录不会注入，挂了
      // 也没人看得见，还会在 /check 里报出一个用不上的 name。
      const skillDef = MODES[state.tone] && state.tools ? buildSkill(state.tone) : null
      const skillKey = skillDef ? skillDef.name : 'none'
      if (record.skillKey !== skillKey) {
        try { record.disposeSkill?.() } catch { /* 忽略 */ }
        record.disposeSkill = null
        record.disposeSkill = skillDef ? registerSkill(live, skillDef) : null
        // 挂不上就不记 key，下次 sync 再试（宿主刚起来时 skills 服务可能还没就位）
        record.skillKey = record.disposeSkill || !skillDef ? skillKey : 'none'
      }

      // 3. 确定性工具：文风开着且工具调用没被关时才挂。
      //
      // 它和闸门口子一样注册在 agent 的 own scope 上，而 own 层工具**绕开
      // restriction**（dsh-tools/lib/index.js:497-501）。所以关掉工具调用时
      // 它必须干脆不挂 —— 否则 restriction 放行 own 层的结果就是「本来只想留
      // 一个口子，结果文风工具也一起留下来了」。
      const wantTool = Boolean(MODES[state.tone]) && state.tools
      const toneToolKey = wantTool ? 'full' : 'none'
      if (record.toneToolKey !== toneToolKey) {
        try { record.disposeTool?.() } catch { /* 忽略 */ }
        record.disposeTool = null
        record.toneToolKey = toneToolKey
        if (wantTool) {
          try { record.disposeTool = live.ctx.tools.register(deslopTool()) } catch { record.disposeTool = null }
        }
      }

      // 4. 「创作中向用户提问」：档位开着 + 工具调用没关 + 用户打开了 ask 开关
      //    才挂 wenfeng_ask。开关关着时**什么都不注册**——上下文里不出现任何
      //    相关工具定义或提示词（用户要求：没开就别污染上下文）。
      const wantAsk = Boolean(MODES[state.tone]) && state.tools && state.ask === true
      const askKey = wantAsk ? 'full' : 'none'
      if (record.askToolKey !== askKey) {
        try { record.disposeAsk?.() } catch { /* 忽略 */ }
        record.disposeAsk = null
        record.askToolKey = askKey
        if (wantAsk) {
          try { record.disposeAsk = live.ctx.tools.register(askTool(record, live)) } catch { record.disposeAsk = null }
        }
      }
    },
  }
  return record
}

/** 每个 agent 挂一次；状态变了重新 sync。 */
function attach(agent) {
  const sid = sessionIdOf(agent)
  if (!sid || !agent?.ctx) return null
  const existing = attached.get(sid)
  if (existing && !existing.dead) {
    existing.agent = agent
    existing.sync()
    return existing
  }
  const record = createRecord(agent, sid)
  attached.set(sid, record)
  try {
    agent.ctx.effect(() => () => record.dispose(), 'dsh-wenfeng: 会话设置')
  } catch { /* 没有 effect 就靠 attached 表自己收 */ }
  try { record.sync() } catch { /* 单个会话出错不影响别人 */ }
  return record
}

/** 状态改了之后立刻对活着的 agent 生效。 */
function applyToSession(sid) {
  const record = attached.get(sid)
  if (record && !record.dead) {
    try { record.sync() } catch { /* 忽略 */ }
  }
  if (agentsCtx) {
    const agent = findAgent(agentsCtx, sid)
    if (agent) attach(agent)
  }
}

function findAgent(ctx, sid) {
  try {
    const agent = ctx.agents?.get?.(sid)
    if (agent) return agent
  } catch { /* 没有就往下找 */ }
  try {
    for (const agent of ctx.agents?.list?.() ?? []) {
      if (sessionIdOf(agent) === sid) return agent
    }
  } catch { /* 忽略 */ }
  return undefined
}

/**
 * 全局工具表变了（新插件装了 / 卸了）就重试一次闸门。
 *
 * 注意：我们自己 `register()` / `restrict()` 也会触发 `tools/change`
 * （ScopedLayers 的 onChange 就 emit 这个事件，dsh-tools/lib/index.js:410-412），
 * 所以这个回环必须靠 record.syncing 挡掉，否则每挂一次闸门就排一次同步、
 * 同步又挂闸门，无限循环。
 *
 * 这里**只补「该关却没关成」的会话**：工具表变化跟「完整模式」的会话无关；
 * 已经挂好闸门的会话也不动 —— restriction 是 inherited 级的，新装的工具
 * 天然被同一条 allow:[] 盖住，不需要重挂。
 */
function scheduleResync() {
  if (resyncTimer) return
  resyncTimer = setTimeout(() => {
    resyncTimer = null
    for (const record of [...attached.values()]) {
      if (record.dead || record.syncing) continue
      if (effective(record.sid).tools) continue
      if (record.gate) continue
      try { record.sync() } catch { /* 忽略 */ }
    }
  }, 0)
  if (typeof resyncTimer?.unref === 'function') resyncTimer.unref()
}

/* ───────────────────────── 确定性工具 ───────────────────────── */

const TOOL_DESCRIPTION = `去掉一段话里的 AI 味：办公文档 / 小说两档。

做两件事：
1. 体检：按这一档的规则扫一遍，列出哪里像机器写的（规则名、命中数、每千字密度、原文片段）
2. 机械清理：只删能百分百确定安全的空话（元话语引导语、套话收尾），规整标点

**小说档只体检、不改写**。中文里「不是 A，而是 B」「这意味着」「命运的齿轮开始转动」对不对
完全看上下文，正则猜错一次就毁原意（会把「他不是别人，是他亲哥」改成「他他亲哥」）。
清单上的项要自己读上下文改，多数情况下正确答案是不改。

办公档的档位：
- light：一个字都不改，只出体检清单
- normal（默认）：删明显的元话语和套话收尾，句子骨架不动
- max：连万能结尾一起处理，可能删掉整个分句

不改代码块、行内代码、URL、路径、表格、HTML 注释；小说档台词默认也不动。

Use it when a draft reads machine-written, and the user wants it to sound human. Pass the
whole passage, not one sentence at a time. Do NOT use it on code, logs, or legal text that
must stay verbatim.

- mode: office（公文/报告/总结/方案）| novel（小说/网文/短篇）；不传就用本会话选的那档
- strength: light | normal | max
- punct: 是否规整标点（默认 true）
- rules: 关掉个别检查项，例如 {"office":{"percent":false}}
- format: text（默认）| json（额外给完整统计和体检清单）`

/* ───────────────────────── 向用户提问（wenfeng_ask） ───────────────────────── */

const ASK_NAME = 'wenfeng_ask'

const ASK_DESCRIPTION = `写小说时向用户（作者）提一个必须由他拍板的问题，然后等他的回答。

**什么时候问**：剧情走向、人物设定、关键取舍、命名、要不要往某个方向写——这些事只有作者定得了，不要自己编了算。先问清楚再动笔。

**什么时候别问**：能用常识或上下文自己补的小事别问；别连着问一堆；一次把要问的都列出来。

用法：\`questions\` 传一组问题，每条有 id（回答里按 id 对上）、question（问题本身）、可选 header（短标题）、可选 options（候选项，推荐的那个放第一个，并在 label 末尾加「(推荐)」）、可选 multi_select（能否多选）。
用户可能在选项外自己写一段话（custom），也可能跳过（selected 空、没有 custom）——跳过的就别再问了，接着写。`

/**
 * 「创作中向用户提问」工具。
 *
 * 只在「档位开着 + 工具调用没关 + 用户打开了 ask 开关」时由 sync() 注册到 agent
 * 自己的 scope 上（和 wenfeng_deslop 一样：own 层绕过 restriction）。
 * 开关关着时**一个字都不注册**，上下文里不会有这个工具的定义。
 *
 * 真正干活的是宿主的 userQuestions 服务（ctx.userQuestions.ask）。它的 answerer
 * 只有主 agent 才有资格用：子 agent 会收到 DELEGATED_CALLER；没有 answerer 时
 * 是 NO_PROVIDER。这些情况都不能把会话弄崩 —— 一律转成可读的文本回给模型。
 */
function askTool(record, live) {
  const askService = () => {
    // 服务名 'userQuestions'。可能挂在 agent ctx 上，也可能只在 root 的 inject
    // 链上 —— 两处都试，谁抛错就换下一个。
    try {
      if (live?.ctx?.userQuestions) return live.ctx.userQuestions
    } catch { /* 没 inject 到 */ }
    try {
      if (rootCtx?.userQuestions) return rootCtx.userQuestions
    } catch { /* 也没 inject 到 */ }
    return null
  }

  return {
    name: ASK_NAME,
    description: ASK_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          description: '要问用户的问题，至少一条。',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '这个问题的稳定 id，回答里按它回填。' },
              question: { type: 'string', description: '要问的具体问题，一句话说清楚。' },
              header: { type: 'string', description: '可选的短标题，比如「选个走向」「确认设定」。' },
              options: {
                type: 'array',
                description: '可选的候选项。推荐的放第一个，并在 label 末尾加「(推荐)」。',
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string', description: '选项的短标签。' },
                    description: { type: 'string', description: '一句话说明这个选项的取舍。' },
                  },
                  required: ['label'],
                },
              },
              multi_select: { type: 'boolean', description: '是否允许用户多选，默认否。' },
            },
            required: ['id', 'question'],
          },
        },
      },
      required: ['questions'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: { text: { type: 'string' } },
      },
      render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
    },
    execute: async (args, exec) => {
      const list = Array.isArray(args?.questions) ? args.questions : []
      const questions = list
        .filter((q) => q && typeof q === 'object' && typeof q.question === 'string' && q.question.trim() !== '')
        .map((q, i) => ({
          id: typeof q.id === 'string' && q.id.trim() !== '' ? q.id : `q${i + 1}`,
          question: String(q.question),
          ...(typeof q.header === 'string' ? { header: q.header } : {}),
          ...(Array.isArray(q.options)
            ? { options: q.options.filter((o) => o && typeof o.label === 'string').map((o) => ({ label: o.label, ...(typeof o.description === 'string' ? { description: o.description } : {}) })) }
            : {}),
          ...(typeof q.multi_select === 'boolean' ? { multiSelect: q.multi_select } : {}),
        }))
      if (questions.length === 0) return { text: '没有给出要问的问题（questions 是空的）。' }

      const service = askService()
      if (!service || typeof service.ask !== 'function') {
        return { text: '这个环境没有可用的「向用户提问」服务，没法问。请自己按常识拿主意，接着写。' }
      }
      try {
        const result = await service.ask({
          questions,
          ...(exec?.agent !== undefined ? { agent: exec.agent } : {}),
          ...(exec?.signal !== undefined ? { signal: exec.signal } : {}),
        })
        const answers = Array.isArray(result?.answers) ? result.answers : []
        if (answers.length === 0) return { text: '用户没有回答。' }
        const lines = answers.map((a) => {
          const sel = Array.isArray(a?.selected) ? a.selected : []
          const parts = []
          if (sel.length) parts.push(sel.map((s) => `「${s}」`).join('、'))
          if (typeof a.custom === 'string' && a.custom.trim() !== '') parts.push(`自己写的：${a.custom}`)
          if (parts.length === 0) return `- ${a?.id ?? ''}：（用户跳过了这个问题，接着写，别再问）`
          return `- ${a?.id ?? ''}：${parts.join('；')}`
        })
        return { text: `用户的回答：\n${lines.join('\n')}` }
      } catch (error) {
        const code = error?.code ?? ''
        const msg = String(error?.message ?? error ?? '')
        if (code === 'DELEGATED_CALLER') return { text: '子 agent 不能直接向用户提问（DELEGATED_CALLER）。把要问的问题写进最后的结果里带回去。' }
        if (code === 'NO_PROVIDER') return { text: '现在没有能接收提问的交互界面（NO_PROVIDER），问了没人答。请按常识拿主意，接着写。' }
        if (code === 'ASK_ABORTED') return { text: '提问被取消了（ASK_ABORTED），接着写。' }
        if (code === 'ASK_TIMED_OUT') return { text: '等用户回答超时了（ASK_TIMED_OUT），接着写。' }
        return { text: `向用户提问失败：${msg || code}` }
      }
    },
  }
}
function deslopTool() {
  return {
    name: 'wenfeng_deslop',
    description: TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要处理的那段文字。整段传进来，不要自己先切句。' },
        mode: { type: 'string', enum: ['office', 'novel'], description: '哪一档。不传就用本会话下拉里选的那档。' },
        strength: { type: 'string', enum: ['light', 'normal', 'max'], description: '改多少。不传就用面板上的设置。' },
        punct: { type: 'boolean', description: '是否规整标点。默认 true；要保持原标点传 false。' },
        rules: {
          type: 'object',
          description: '按档位关掉个别检查项，形如 {"office":{"percent":false}}。不传就全开。',
          additionalProperties: true,
        },
        format: { type: 'string', enum: ['text', 'json'], description: 'text 只给改后的文字；json 额外给统计和体检清单。' },
      },
      required: ['text'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'text'],
        properties: { ok: { type: 'boolean' }, text: { type: 'string' } },
      },
      render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
    },
    execute: async (args, context) => {
      const src = String(args?.text ?? '')
      if (!src.trim()) return { ok: false, text: '没有收到文字（text 是空的）。' }
      // 这个工具是按会话注册的，正常能拿到 agent；拿不到就退回第一个挂着的会话，
      // 只为把面板上的参数带进来，不影响输出正确性。
      const sid = sessionIdOf(context?.agent)
        ?? [...attached.values()].find((r) => !r.dead)?.sid
        ?? ''
      const state = stateOf(sid)
      const mode = args?.mode === 'office' || args?.mode === 'novel' ? args.mode : (MODES[state.tone] ? state.tone : 'office')
      const strength = STRENGTH_IDS.includes(args?.strength) ? args.strength : state.deslop.strength
      const punct = typeof args?.punct === 'boolean' ? args.punct : state.deslop.punct
      const rules = { ...state.deslop.rules[mode], ...(args?.rules?.[mode] ?? {}) }
      const result = applyDeslop(src, { mode, strength, punct, rules })
      if (args?.format === 'json') {
        return { ok: true, text: JSON.stringify(result, null, 2) }
      }
      // 默认只回改后的正文 —— 清单另附，免得模型把统计当成正文的一部分。
      const changed = result.text !== src
      const head = changed ? result.text : '（这一档没有能机械改动的地方，原文未动。）\n\n' + src
      const findings = result.stats.findings ?? []
      if (findings.length === 0) return { ok: true, text: head }
      const lines = findings.map((f) => `- ${f.label}：${f.count} 处（${f.perKilo}/千字，${f.severity === 'review' ? '建议重写' : '仅供参考'}）${f.samples.length ? '　例：' + f.samples.slice(0, 2).join('｜') : ''}`)
      return { ok: true, text: `${head}\n\n---\n体检清单（这些没法机械改，要你自己按上下文处理）：\n${lines.join('\n')}` }
    },
  }
}

/* ───────────────────────── HTTP ───────────────────────── */

function sendJson(res, code, value) {
  res.statusCode = code
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(value))
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 1_000_000) req.destroy()
    })
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}) } catch { resolve({}) }
    })
    req.on('error', () => resolve({}))
  })
}

/** 面板要的元信息：档位、强度、当前档位的检查项清单和参数。 */
function metaFor(state) {
  const mode = MODES[state.tone] ? state.tone : null
  return {
    tones: toneOptions(),
    strengths: Object.entries(STRENGTHS).map(([id, s]) => ({ id, label: s.label, labelEn: s.labelEn, hint: s.hint, hintEn: s.hintEn })),
    rules: mode ? ruleGroups(mode) : [],
    // 参数定义每档固定，和当前选没选档位无关 —— 面板切档时不用再问一次。
    params: mode ? paramMeta(mode) : [],
    // 当前档位的技能（模型可以调 skill 工具加载的深度手册）；没选档位就是 null。
    skill: mode ? SKILL_INFO[mode] ?? null : null,
    // 技能服务挂上了没有 —— 面板上用来解释「为什么提示词里有深度手册这一节」
    skills: Boolean(skillsCtx),
  }
}

/* ───────────────────────── 插件入口 ───────────────────────── */

export function apply(root, config = {}) {
  rootCtx = root
  loadState()

  // 宿主配置只当默认值用，不覆盖用户已经调过的会话设置。
  if (typeof config?.tools === 'boolean' || typeof config?.tone === 'string') {
    const fallback = normalize(config)
    for (const [sid, state] of sessions.entries()) sessions.set(sid, normalize({ ...fallback, ...state }))
    Object.assign(DEFAULTS, fallback)
  }

  // 技能服务：拿到带 skills 能力的 ctx 存起来，全局兜底那份要用。
  // 这个 inject 是独立的一段 —— 技能服务缺失时插件其余部分照常工作。
  root.inject(['skills'], (ctx) => {
    skillsCtx = ctx
    ctx.effect(() => () => {
      // 插件卸载时把全局挂的技能一起摘掉，否则重载后同名会被「先到先得」挡住。
      for (const entry of [...globalSkills.values()]) {
        try { entry.dispose?.() } catch { /* 忽略 */ }
      }
      globalSkills.clear()
      skillsCtx = null
    }, 'dsh-wenfeng: 技能收尾')
    // 服务就位后补挂一次：插件可能在 agent 已经挂完之后才看到 skills
    scheduleResync()
  })

  // 每个会话按自己的设置挂上（提示词 / 工具 / 技能）。
  root.inject(['agents'], (ctx) => {
    agentsCtx = ctx
    const off = ctx.on('agent/created', (payload) => {
      try { attach(payload?.agent) } catch { /* 一个会话挂不上不影响别的 */ }
      return undefined
    })
    ctx.effect(() => off, 'dsh-wenfeng: agent/created')

    // 已经活着的会话（插件后装 / 重启回来）也要挂上
    try {
      for (const agent of ctx.agents.list() ?? []) attach(agent)
    } catch { /* 忽略 */ }

    const offChange = ctx.on('tools/change', () => scheduleResync())
    ctx.effect(() => offChange, 'dsh-wenfeng: tools/change')

    ctx.effect(() => () => {
      if (resyncTimer) { clearTimeout(resyncTimer); resyncTimer = null }
      for (const record of [...attached.values()]) record.dispose()
    }, 'dsh-wenfeng: 全局收尾')
  })

  root.inject(['webServer'], (ctx) => {
    const handler = async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1')
      const path = url.pathname.replace(/^\/api\/wenfeng/, '') || '/'

      if (req.method === 'GET' && (path === '/' || path === '/state')) {
        const sid = url.searchParams.get('session') || ''
        const state = stateOf(sid)
        return sendJson(res, 200, { ok: true, rev: REV, session: sid, ...state, ...metaFor(state) })
      }

      if (req.method === 'POST' && path === '/state') {
        const body = await readBody(req)
        const sid = String(body?.session ?? '')
        if (!sid) return sendJson(res, 400, { ok: false, error: '缺少 session' })
        const next = patchState(sid, { tools: body?.tools, tone: body?.tone, ask: body?.ask, deslop: body?.deslop })
        applyToSession(sid)
        return sendJson(res, 200, { ok: true, rev: REV, session: sid, ...next, ...metaFor(next) })
      }

      // 诊断用：问「这个 agent 现在实际看得见什么工具、闸门挂没挂上」。
      // 走 definitions()（= view().visible，restriction 已经生效），绝不碰
      // selectExecutor —— 那玩意儿在 executor 缺席时会抛，诊断路由不该崩。
      if (req.method === 'GET' && path === '/check') {
        const sid = url.searchParams.get('session') || ''
        const inspect = (agent) => {
          const record = attached.get(sessionIdOf(agent))
          const s = stateOf(sessionIdOf(agent))
          let names = null
          let error = null
          try {
            names = (agent.ctx?.tools?.definitions(agent) ?? []).map((d) => d?.name).filter((n) => typeof n === 'string')
          } catch (e) { error = String(e?.message ?? e) }
          return {
            session: sessionIdOf(agent),
            state: s,
            // gate=true 表示「工具调用关着、且口子已经挂上」，此时应该只看得见
            // 一个 wenfeng_tools_on。
            gate: Boolean(record?.gate),
            toolCount: names ? names.length : null,
            tools: names,
            // 技能挂没挂上是另一回事，单独报（工具关掉时目录本来就不注入）
            skill: record?.skillKey ?? 'none',
            error,
          }
        }
        if (!sid) {
          return sendJson(res, 200, { ok: true, rev: REV, agents: [...(agentsCtx?.agents?.list?.() || [])].map(inspect) })
        }
        const agent = agentsCtx ? findAgent(agentsCtx, sid) : undefined
        if (!agent) return sendJson(res, 200, { ok: false, rev: REV, reason: 'no live agent for session' })
        return sendJson(res, 200, { ok: true, rev: REV, ...inspect(agent) })
      }

      // 面板上的「试一段」/ 命令行调试都走这个：只看效果，不改会话状态。
      if (req.method === 'POST' && path === '/preview') {
        const body = await readBody(req)
        const src = String(body?.text ?? '')
        if (!src.trim()) return sendJson(res, 200, { ok: false, error: '没有文字' })
        const sid = String(body?.session ?? '')
        const state = stateOf(sid)
        const mode = body?.mode === 'office' || body?.mode === 'novel' ? body.mode : (MODES[state.tone] ? state.tone : 'office')
        const strength = STRENGTH_IDS.includes(body?.strength) ? body.strength : state.deslop.strength
        const punct = typeof body?.punct === 'boolean' ? body.punct : state.deslop.punct
        const rules = { ...state.deslop.rules[mode], ...(body?.rules?.[mode] ?? {}) }
        if (body?.lintOnly) {
          return sendJson(res, 200, { ok: true, mode, strength, rules, lint: lintText(src, { mode, rules }), original: src })
        }
        if (body?.punctOnly) {
          return sendJson(res, 200, { ok: true, mode, ...normalizePunct(src, { quoteMode: mode === 'office' ? 'curly' : 'keep' }), original: src })
        }
        const result = applyDeslop(src, { mode, strength, punct, rules })
        return sendJson(res, 200, { ok: true, mode, strength, ...result, original: src })
      }

      return sendJson(res, 404, { ok: false, error: `unknown ${req.method} ${path}` })
    }

    const server = ctx.webServer || (typeof ctx.get === 'function' ? ctx.get('webServer') : undefined)
    if (!server || typeof server.register !== 'function') return
    try {
      ctx.effect(() => server.register({
        kind: 'prefix',
        path: '/api/wenfeng',
        handler: (req, res) => {
          Promise.resolve(handler(req, res)).catch((error) => {
            try { sendJson(res, 500, { ok: false, error: error?.message ?? String(error) }) } catch { /* 已经走了 */ }
          })
        },
      }), 'dsh-wenfeng: /api/wenfeng')
    } catch { /* 端口被别人占了也还能用，只是面板读不到状态 */ }
  })
}
