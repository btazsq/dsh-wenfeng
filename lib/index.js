/**
 * dsh-wenfeng —— 在对话框里改文风，顺带把工具定义压薄
 *
 * 两件事：
 *   1. 工具定义语句开关（默认开 = 保留完整定义）。关掉之后**工具照旧能调用**，
 *      只是发给模型的声明被换成了精简影子：描述压成一句话，参数 schema 里的
 *      说明文字全部摘掉，名字/类型/枚举/required 一个不少。走的是在 agent
 *      自己的 scope 里 `tools.register()` 同名影子定义这条路。
 *   2. 文风优化器下拉。第一档「鱼群拓扑」参考 MX3a48c5/dsh-fish-tone：
 *      系统提示词里挂一节，让模型自己就这么说话；再配一个确定性工具，
 *      把写好的话往人的方向掰一点点。
 *
 * 状态按会话存在 state.json 里，设置页/输入框里的面板都读写它。
 *
 * ── 为什么既不用 tools.setExecutor() 也不用 tools.restrict() ─────────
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
 * 退一步用 `tools.restrict({ allow: [] })` 也不再走了：restriction 作用于
 * `view().visible`（:477-508），工具会从可见集合里整个消失，模型根本调不到 ——
 * 用户实测「一开插件就不能调用工具」。而且 own-scope 注册绕开 restriction，
 * 想连自己的工具一起藏还得额外处理。
 *
 * 现在的做法只动**声明文本**，不动可见性：`view()` 里 own 层无条件覆盖
 * inherited 的 `visible` / `registrations`（:497-501），所以给 agent scope 注册
 * 一份同名影子定义，就等于「系统提示词里看到的定义」换了，而
 * `executable()` → `get()` → 拿到的也是这份影子，它把 `execute` / `output` /
 * `when` / `timeoutMs` 全部原样转发，执行与结果渲染一字未改。
 */

import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-wenfeng'

const HERE = dirname(fileURLToPath(import.meta.url))
const STATE_FILE = process.env.DSH_WENFENG_STATE || join(HERE, '..', 'state.json')

const DEFAULTS = { tools: true, tone: 'off' }
const TONE_SECTION = 'wenfeng:tone'
const TONE_SECTION_ORDER = 921
// 热更新/重装时用来查面板拿到的到底是不是新代码
const REV = 'shadow-v4'

/* ───────────────────── 文风档位（下拉里的选项） ───────────────────── */

/** 档位表。以后加第二档就往这里加一行 + 在 TONES 里给提示词。 */
const TONES = {
  'fish-tone': {
    label: '鱼群拓扑（人味）',
    labelEn: 'Fish school (human-ish)',
    prompt: `## 说话的松紧（文风插件）

你说话像个活人，不像一份报告。全部规则只有一条：**把话往人的方向掰一点点**。

- **犹豫是半秒，不是一句。** 偶尔顿一下（「……」「嗯」），别每次都顿；顿一整个句子的不是犹豫，是卡壳。
- **句尾可以挂一个没用的小尾巴**，一句最多一个，挂了就别解释为什么挂。能挂的是「啊 / 啦 / 嘛」，以及形容词谓语的「的」（"这事挺麻烦的"）。「吧」只在提建议、让人做事时用（"先这样吧"）；挂在陈述句后面是病句。句尾的「就」也别挂。
- **废话要有，但少。** 一天多说三百句废话的人让人烦，不是让人喜欢。
- **语病不是零，但很少。** 不到三百字的短回复一个都不留；三百字以上，八百字里最多一个不明显的；两千字才允许一个明显的。全干净像校对稿，全脏是没写。
- **越没用越像人 —— 只在闲聊、评论、解释里成立。** 写代码、报数字、贴路径、给结论的时候，一个字都别加。
- **事实不动。** 改语气不改事实：不补数字、不补经历、不删「可能 / 据说 / 通常」这类限定词。
- **关系要挂出来。** 「我也试过」「好像挺麻烦」—— 一个「也」把人拉进来，一个「好像」把断言变回猜测。数字、代码、结论里不加。
- **双向鱼群拓扑：每句话只跟它前后两句握手。** 别为了「整段风格统一」回头改已经说出口的话 —— 那是排版，不是说话。
- 用户明确要求严谨、正式，或者这就是一份报告时，这一节整节失效。`,
  },
}

function toneOptions() {
  const out = [{ id: 'off', label: '默认（不加料）', labelEn: 'Default (plain)' }]
  for (const [id, tone] of Object.entries(TONES)) out.push({ id, label: tone.label, labelEn: tone.labelEn })
  return out
}

/* ───────────────────────── 确定性文风引擎 ───────────────────────── */

/** strength → 各档概率。light 是「掰一点点」，max 是「掰过头」。 */
const LEVELS = {
  off: { tail: 0, hesFirst: 0, hesOther: 0, filler: 0 },
  light: { tail: 0.15, hesFirst: 0.4, hesOther: 0.03, filler: 0 },
  normal: { tail: 0.32, hesFirst: 0.7, hesOther: 0.08, filler: 0.12 },
  max: { tail: 0.55, hesFirst: 0.9, hesOther: 0.15, filler: 0.35 },
}

const WH_WORD = /(什么|怎么|怎样|咋|哪|谁|为啥|为什么|多少|几|干嘛|何时)/
const SUGGEST_HEAD = /^\s*(那就|就这样|先|不如|要不|还是|干脆|直接|咱|建议|不妨|再|快)/
const SUGGEST_TAIL = /(一下|看看|试试|想想|再说|加油)$/
const DEGREE = /(挺|很|蛮|特别|非常|太|真|有点|够|最|更)/
const ADJ_TAIL = new Set([...'好对行差快慢大小多少难易累忙怪冷热香甜苦远近高低久早晚真假强弱'])
const ADJ_TAIL_WORDS = new Set([
  '麻烦', '好看', '好听', '好玩', '好吃', '好用', '舒服', '离谱', '抽象',
  '恶心', '省事', '靠谱', '闹心', '上头', '带感', '漂亮', '干净', '简单',
  '复杂', '稳定', '流畅', '粗糙', '无聊', '有意思', '没意思',
])
const HESITATIONS = ['嗯……', '呃，', '……', '这个，']
const FILLERS = ['反正也差不多', '大概就这么个意思', '说不太清']
const ALREADY_SOFT = new Set([...'吧的啦嘛啊呀哦呢么吗呗'])
const STRUCTURAL = /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|\||>|```|~~~)/
const LOOKS_LIKE_CODE = /^\s*(\$|\.{0,2}\/|~\/|[A-Za-z]:\\|npm |pnpm |git |node |python|uv )/
const PROTECTED_SPAN = /(```|~~~|`[^`]+`|https?:\/\/\S+|\/[\w.-]+\/[\w./-]+|--[\w-]{2,}|@[A-Za-z0-9_-]+)/
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/
const TRAILING_EMOJI = /(\[[^\]]{1,12}\]|\([^)]{1,12}\)|（[^）]{1,12}）|[´｀ω･∇^_]{2,})$/

/** 同一句能不能挂「吧」：得本身是建议/祈使句。 */
function isSuggestion(sentence) {
  const s = String(sentence ?? '').replace(TRAILING_EMOJI, '').trim()
  return SUGGEST_HEAD.test(s) || SUGGEST_TAIL.test(s)
}

/** 能不能挂「的」：形容词谓语 + 有程度副词 + 不是比较句 + 本来没有「的」。 */
function canTakeDe(s) {
  if (!ADJ_TAIL.has(s[s.length - 1]) && !ADJ_TAIL_WORDS.has(s.slice(-2))) return false
  if (!DEGREE.test(s)) return false
  if (/比|不如/.test(s)) return false
  if (s.includes('的')) return false
  return true
}

/** 这一句能挂哪些尾巴（按权重展开成候选数组）。 */
function tailCandidates(body) {
  const s = String(body).replace(TRAILING_EMOJI, '').trim()
  const out = []
  const table = [
    { ch: '啊', weight: 4 },
    { ch: '啦', weight: 1 },
    { ch: '嘛', weight: 1, ok: (x) => !WH_WORD.test(x) },
    { ch: '吧', weight: 2, ok: (x) => !WH_WORD.test(x) && isSuggestion(x) },
  ]
  for (const p of table) {
    if (p.ok && !p.ok(s)) continue
    for (let i = 0; i < (p.weight ?? 1); i++) out.push(p.ch)
  }
  if (canTakeDe(s)) out.push('的', '的', '的', '的')
  return out
}

/** mulberry32：同一个 seed 永远给同一串数。 */
export function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 把一行切成「句子 + 它后面的分隔符」，标点原样保留。 */
export function splitSentences(line) {
  const out = []
  const re = /([^。！？!?…；;]+)([。！？!?…；;]*)/g
  let m
  while ((m = re.exec(line)) !== null) {
    if (m[0] === '') break
    out.push({ body: m[1], sep: m[2] })
  }
  return out
}

/** 结构性的一行 / 看起来像命令或路径的一行，整行不动。 */
export function isStructuralLine(line) {
  return STRUCTURAL.test(line) || LOOKS_LIKE_CODE.test(line)
}

/** 这一句能不能挂尾巴（挂了不能变成病句）。 */
export function canTakeParticle(sentence) {
  const raw = String(sentence ?? '').trim()
  const s = raw.replace(TRAILING_EMOJI, '').trim()
  if (s.length < 4) return false
  if (!CJK.test(s)) return false
  if (PROTECTED_SPAN.test(s)) return false
  const last = s[s.length - 1]
  if (ALREADY_SOFT.has(last)) return false
  if ('：:，,、；;（(【[「'.includes(last)) return false
  if (/[\dA-Za-z]/.test(last)) return false
  return true
}

/**
 * 把一段话往人的方向掰一点点（双向鱼群拓扑）。
 * 正反两遍扫：一遍只跟前一条鱼握手（挂尾巴），一遍只跟后一条（学犹豫）。
 * @param {string} text
 * @param {{ strength?: 'off'|'light'|'normal'|'max', seed?: number, protect?: boolean }} [opts]
 * @returns {{ text: string, stats: object }}
 */
export function applyTone(text, opts = {}) {
  const strength = opts.strength ?? 'light'
  const level = LEVELS[strength] ?? LEVELS.light
  const seed = Number.isFinite(opts.seed) ? opts.seed : 7
  const protect = opts.protect !== false
  const rng = mulberry32(seed)

  const src = String(text ?? '')
  if (!src.trim() || strength === 'off') return { text: src, stats: emptyStats(src, strength, seed) }

  const lines = src.split('\n')
  const units = []
  const perLine = []

  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence
    const structural = protect && (inFence || isStructuralLine(line))
    const parts = structural ? [] : splitSentences(line)
    const slice = []
    for (let j = 0; j < parts.length; j++) {
      const u = { body: parts[j].body, sep: parts[j].sep, tail: null, hes: null, filler: null }
      units.push(u)
      slice.push(u)
    }
    perLine.push(structural ? null : slice)
  }

  if (units.length === 0) return { text: src, stats: emptyStats(src, strength, seed) }

  const shortText = src.length < 40
  const eligible = units.map((u) => canTakeParticle(u.body))
  const hesEligible = units.map((u) => {
    const body = u.body.trim()
    return body.length >= 4 && CJK.test(body) && !PROTECTED_SPAN.test(body) && !/[：:]$/.test(body)
  })

  // 正向：只跟前一条鱼握手。邻居挂了尾巴，我也更容易挂。
  let prevTail = false
  for (let i = 0; i < units.length; i++) {
    if (!eligible[i]) { prevTail = false; continue }
    const p = level.tail + (prevTail ? 0.25 : 0)
    if (rng() < p) {
      const cands = tailCandidates(units[i].body)
      units[i].tail = cands[Math.floor(rng() * cands.length)]
      prevTail = true
    } else prevTail = false
  }

  // 反向：只跟后一条鱼握手。握完就学会了犹豫。
  let nextHes = false
  for (let i = units.length - 1; i >= 0; i--) {
    const u = units[i]
    if (!hesEligible[i]) { nextHes = false; continue }
    let p = i === 0 ? level.hesFirst : level.hesOther
    if (shortText) p *= 0.4
    if (nextHes) p += 0.2
    if (level.filler > 0 && u.body.length >= 12 && rng() < level.filler) {
      u.filler = FILLERS[Math.floor(rng() * FILLERS.length)]
    }
    if (rng() < p) {
      const hes = HESITATIONS[Math.floor(rng() * HESITATIONS.length)]
      const bare = hes.replace(/[，,…]/g, '')
      if (!u.body.trim().startsWith(bare)) { u.hes = hes; nextHes = true } else nextHes = false
    } else nextHes = false
  }

  const outLines = lines.slice()
  for (let i = 0; i < perLine.length; i++) {
    const slice = perLine[i]
    if (!slice || slice.length === 0) continue
    let rebuilt = ''
    for (const u of slice) {
      let body = u.body
      if (u.hes) body = u.hes + body.replace(/^\s+/, '')
      if (u.filler) {
        const trimmed = body.replace(/\s+$/, '')
        const m = TRAILING_EMOJI.exec(trimmed)
        body = m
          ? trimmed.slice(0, m.index).replace(/[，,]$/, '') + '，' + u.filler + m[0]
          : trimmed + '，' + u.filler
      }
      if (u.tail) {
        const trimmed = body.replace(/\s+$/, '')
        const m = TRAILING_EMOJI.exec(trimmed)
        body = m ? trimmed.slice(0, m.index) + u.tail + m[0] : trimmed + u.tail
      }
      rebuilt += body + u.sep
    }
    outLines[i] = rebuilt
  }

  const out = outLines.join('\n')
  return { text: out, stats: statsOf(units, eligible, src, out, strength, seed) }
}

function emptyStats(src, strength = 'off', seed = 7) {
  return {
    strength, seed, units: 0, eligible: 0, tails: 0, hesitations: 0, fillers: 0,
    particles: {}, insertedChars: 0, sourceChars: String(src ?? '').length, uselessness: 0,
  }
}

function statsOf(units, eligible, src, out, strength, seed) {
  const tails = units.filter((u) => u.tail).length
  const hesitations = units.filter((u) => u.hes).length
  const fillers = units.filter((u) => u.filler).length
  const insertedChars = out.length - src.length
  const particles = {}
  for (const u of units) if (u.tail) particles[u.tail] = (particles[u.tail] ?? 0) + 1
  const uselessness = Math.min(1, insertedChars / Math.max(1, src.length))
  return {
    strength, seed, units: units.length, eligible: eligible.filter(Boolean).length,
    tails, hesitations, fillers, particles, insertedChars,
    sourceChars: src.length, uselessness: Number(uselessness.toFixed(3)),
  }
}

/* ───────────────────────── 状态（按会话） ───────────────────────── */

/** 内存里的那一份：sessionId → { tools, tone } */
const sessions = new Map()

function normalize(raw) {
  const out = { ...DEFAULTS }
  if (typeof raw?.tools === 'boolean') out.tools = raw.tools
  if (typeof raw?.tone === 'string' && (raw.tone === 'off' || TONES[raw.tone])) out.tone = raw.tone
  return out
}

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
  const payload = { version: 1, sessions: Object.fromEntries([...sessions.entries()]) }
  mkdirSync(dirname(STATE_FILE), { recursive: true })
  writeFileSync(STATE_FILE + '.tmp', JSON.stringify(payload, null, 2) + '\n')
  renameSync(STATE_FILE + '.tmp', STATE_FILE)
}

/** 读某个会话的状态；没有就返回默认值（不写盘）。 */
function stateOf(sid) {
  if (!sid) return { ...DEFAULTS }
  const found = sessions.get(sid)
  return found ? { ...found } : { ...DEFAULTS }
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
  const next = normalize({ ...stateOf(sid), ...clean })
  if (sid) {
    sessions.set(sid, next)
    try { saveState() } catch { /* 写盘失败不影响这次生效 */ }
  }
  return next
}

/* ─────────────────── 精简工具定义（影子注册） ─────────────────── */

/**
 * 影子注册：在 agent 自己的 scope 里注册一个**同名**的极简定义。
 *
 * 为什么这条路安全（dsh-tools/lib/index.js）：
 *   - `view(scope)` 里 own 层无条件覆盖 inherited 的 `visible`/`registrations`
 *     （:497-501），所以同名影子直接替换掉模型看到的声明。
 *   - 工具声明只由 ToolsService 构造函数的 provider 投影，取的是
 *     `definitions(scope)` = `view().visible`（:418-424、:579-581），不碰 executor。
 *   - `executable()` → `view().registrations.get(name)?.when` 与 `visible`
 *     （:530-534），拿到的也是影子；影子把 `execute`/`output`/`timeoutMs`/
 *     `isConcurrencySafe`/`finalizeContent`/`projectContent` 全部转发，
 *     执行与渲染一字未改（pipeline 只会用到这几个成员）。
 *   - 撤销 = 调 `register()` 返回的 disposer，退化成 inherited 的完整定义，
 *     不占 executor、不留空 record，插件卸载/热重载都不会把会话弄坏。
 *
 * 已知边界：`run_code` 是保留名，`register()` 会直接抛（:440），跳过它 ——
 * 它是 PTC 模式的传输工具，始终保留完整声明。
 */

/** 一句话描述最多留这么长；超了按词边界截断。 */
const SLIM_DESC_MAX = 100
/** 这些键只影响「读起来舒服」，对模型调用的正确性没有贡献，整棵 schema 里全删。 */
const DROP_SCHEMA_KEYS = new Set(['description', 'title', 'examples', '$comment', 'markdownDescription'])
/** 这些键的值本身是「名字 → schema」映射：里面的键名是参数名，不是注解。 */
const NAME_MAP_KEYS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'])
/** 这些键的值是数据而不是 schema，原样保留，不能进去删键。 */
const DATA_KEYS = new Set(['default', 'const', 'enum'])

/** 取第一句（中英文标点都算句界），去掉换行后的续行。 */
function firstSentence(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return ''
  let head = raw
  const cjk = head.search(/[\n。！？]/)
  if (cjk >= 0) head = head.slice(0, cjk)
  // 英文句号：后面跟空白或大写字母才算句界，避免把 3.5 / v1.2 切断
  const ascii = head.search(/\.(?=\s)|\.(?=[A-Z])/)
  if (ascii > 0) head = head.slice(0, ascii + 1)
  return head.trim()
}

/** 描述压成一句，长句按词边界截断。 */
function slimDescription(description) {
  if (typeof description !== 'string') return description
  const head = firstSentence(description)
  if (head.length <= SLIM_DESC_MAX) return head
  let cut = head.slice(0, SLIM_DESC_MAX)
  const space = cut.lastIndexOf(' ')
  if (space > SLIM_DESC_MAX * 0.6) cut = cut.slice(0, space)
  return `${cut.trimEnd()}…`
}

/**
 * 递归剥掉 schema 里的说明性字段，结构（type / properties / required / enum /
 * items / $defs / anyOf…）一个不动 —— 模型拿到的仍是能正确填参数的结构，
 * 只是少了每个字段的长篇注解。
 */
function slimSchema(value) {
  if (Array.isArray(value)) return value.map(slimSchema)
  if (value === null || typeof value !== 'object') return value
  const out = {}
  for (const [key, inner] of Object.entries(value)) {
    // `default` / `const` / `enum` 里是**数据**，不是 schema。曾经踩过的坑：
    // 无脑递归会把 enum 里的 `"description"` 字符串当注解删掉的键，虽然这里
    // 只是保留原值，但统一在这里挡一道，语义清楚。
    if (DATA_KEYS.has(key)) {
      out[key] = inner
      continue
    }
    // `properties` / `$defs` 这类映射的**键名是参数名**，绝不能按注解名单删。
    // 之前的实现就是这么错的：有个工具的参数正好叫 `description`，被整条删掉，
    // 而 `required: ["description"]` 还留着 → 模型看到一个没有定义却必填的参数。
    if (NAME_MAP_KEYS.has(key) && inner !== null && typeof inner === 'object' && !Array.isArray(inner)) {
      const map = {}
      for (const [name, schema] of Object.entries(inner)) map[name] = slimSchema(schema)
      out[key] = map
      continue
    }
    if (DROP_SCHEMA_KEYS.has(key)) continue
    out[key] = slimSchema(inner)
  }
  return out
}

/** 参数 schema 精简版；万一源 schema 不是无损 JSON 就退回一个宽松对象。 */
function slimParameters(parameters) {
  if (parameters === undefined || parameters === null) {
    return { type: 'object', properties: {}, additionalProperties: true }
  }
  try {
    return slimSchema(parameters)
  } catch {
    return { type: 'object', properties: {}, additionalProperties: true }
  }
}

/** 按原定义造一份影子；除描述与参数注解外，一切原样转发。 */
function shadowDefinition(original) {
  return {
    ...original,
    description: slimDescription(original.description),
    parameters: slimParameters(original.parameters),
  }
}

/**
 * 当前 scope 下 inherited（global + 祖先层）的工具清单。
 * `restrictableNames` 只收 inherited 名字，所以它天然排除我们自己注册的影子；
 * 仍然用 view() 取定义，是因为影子存在时 own 层会覆盖，需要按「当前值」判断是否需要重挂。
 */
function toolViewOf(agent) {
  const tools = agent?.ctx?.tools
  if (!tools || typeof tools.view !== 'function') return null
  for (const key of [agent, agent?.ctx]) {
    try {
      const view = tools.view(key)
      if (view && view.restrictableNames instanceof Set && view.restrictableNames.size >= 0) return view
    } catch { /* 下一个 */ }
  }
  return null
}

/** 摘掉这一层影子：交还给 inherited 的完整定义。 */
function clearShadows(record) {
  for (const [name, shadow] of [...record.shadows]) {
    try { shadow.dispose?.() } catch { /* 已经走了 */ }
    record.shadows.delete(name)
  }
}

/**
 * 让影子集合与当前工具表对齐。
 *
 * 只做增量：**已经有影子的名字一律跳过**。原因是 `view()` 的 own 层会覆盖
 * inherited，一旦挂了影子，`view.visible.get(name)` 读回来的就是影子自己，
 * 拿它再注册一次没有任何意义；更重要的是 `register()` 会 emit `tools/change`，
 * 而 `tools/change` 又会排一次同步 —— 每次都重挂就会无限打转。
 *
 * 代价：某个工具的实现被热替换（同名）时，影子里的 `execute` 还是旧的。开关
 * 来回切一次、或会话重挂就会重新取到新实现。
 *
 * @param {object} record
 * @param {object} live 当前活着的 agent
 * @param {boolean} slim true = 挂影子（精简声明），false = 全撤
 */
function syncShadows(record, live, slim) {
  if (!slim) { clearShadows(record); return }
  const tools = live?.ctx?.tools
  if (!tools || typeof tools.register !== 'function') return
  const view = toolViewOf(live)
  if (!view) return

  // inherited 层当前可见（且没被 restriction 挡掉）的名字
  const names = []
  for (const name of view.restrictableNames ?? []) {
    // 保留名：register() 直接抛，跳过（PTC 传输工具，保持完整声明）
    if (name === 'run_code') continue
    if (view.visible.get(name) === undefined) continue
    names.push(name)
  }

  // 已经不在这张表里的影子（插件卸载 / 名字变了）要撤掉
  for (const name of [...record.shadows.keys()]) {
    if (names.includes(name)) continue
    try { record.shadows.get(name)?.dispose?.() } catch { /* 忽略 */ }
    record.shadows.delete(name)
  }

  for (const name of names) {
    if (record.shadows.has(name)) continue // 已经有影子，不重挂（见上面的注释）
    const source = view.visible.get(name)
    const registration = view.registrations.get(name)
    try {
      const definition = shadowDefinition(source)
      const options = registration?.when === undefined ? {} : { when: registration.when }
      const dispose = tools.register(definition, options)
      record.shadows.set(name, { dispose, definition, source })
    } catch { /* 单个工具挂不上不影响别的 */ }
  }
}


/* ───────────────────────── 每个会话的挂载 ───────────────────────── */

const attached = new Map() // sessionId → 记录
let rootCtx = null
// root ctx 没 inject agents，直接摸 ctx.agents 会抛 "cannot get property without inject"。
// 这里把真正带 agents 能力的 ctx 记下来给诊断路由用。
let agentsCtx = null
let resyncTimer = null

function sessionIdOf(agent) {
  return agent?.id ?? agent?.sessionId ?? agent?.session?.id
}

/**
 * 该会话现在的「有效」设置。
 *
 * 注意 `tools` 这个名字现在表示「工具定义语句」：true = 发完整定义，
 * false = 发精简影子。工具本身在任何情况下都照旧可调用，所以这里没有
 * 任何「工具是否可用」的派生字段 —— 有的话就说明又走回了隐藏工具的老路。
 */
function effective(sid) {
  return stateOf(sid)
}

function createRecord(agent, sid) {
  const record = {
    agent,
    sid,
    // 精简后的影子定义：name → { dispose, definition, source }
    shadows: new Map(),
    // 防重入：挂影子会触发 tools/change，而 tools/change 又会回来同步
    syncing: false,
    disposePrompt: null,
    disposeTool: null,
    // 当前挂着的 wenfeng_tone 是按哪种形态注册的：'full' | 'slim' | 'none'。
    // 光看 disposeTool 是否存在不够，因为开关从完整切到精简时两个形态都存在。
    toneToolKey: 'none',
    tone: 'off',
    dead: false,
    dispose() {
      if (record.dead) return
      record.dead = true
      clearShadows(record)
      for (const fn of [record.disposePrompt, record.disposeTool]) {
        try { fn?.() } catch { /* 已经走了 */ }
      }
      record.disposePrompt = record.disposeTool = null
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
        // 1. 工具定义语句：关 → 挂精简影子（工具照旧可调）；开 → 全部撤掉
        syncShadows(record, live, !state.tools)
      } catch { /* 单个会话出错不影响别人 */ } finally {
        record.syncing = false
      }
      // 2. 文风提示词：跟着 tone 走（工具不在这里管，见第 3 段）
      if (record.tone !== state.tone) {
        try { record.disposePrompt?.() } catch { /* 忽略 */ }
        record.disposePrompt = null
        record.tone = state.tone
        const tone = TONES[state.tone]
        if (tone) {
          try {
            record.disposePrompt = live.ctx.systemPrompt.section({
              name: TONE_SECTION,
              order: TONE_SECTION_ORDER,
              text: tone.prompt,
            })
          } catch { record.disposePrompt = null }
        }
      }
      // 3. 确定性工具：文风开着才挂，并且**它自己也受工具定义语句开关管**。
      //
      // 它注册在 agent 的 own scope 上，而 `syncShadows()` 只遍历 inherited 名字
      // （own 层工具绕开 restriction，也绕开影子遍历），所以它不会被通用影子机制
      // 覆盖 —— 必须在注册时就选好要发哪一版。曾经漏了这一步：切到精简后
      // `wenfeng_tone` 的 490 字描述 + 456 字节 schema 原样进了上下文。
      const wantTool = Boolean(TONES[state.tone])
      const toneToolKey = wantTool ? (!state.tools ? 'slim' : 'full') : 'none'
      if (record.toneToolKey !== toneToolKey) {
        try { record.disposeTool?.() } catch { /* 忽略 */ }
        record.disposeTool = null
        record.toneToolKey = toneToolKey
        if (wantTool) {
          try {
            const definition = state.tools ? toneTool() : shadowDefinition(toneTool())
            record.disposeTool = live.ctx.tools.register(definition)
          } catch { record.disposeTool = null }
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
 * 全局工具表变了（新插件装了 / 卸了）就补一次影子。
 *
 * 注意：我们自己 `register()` 影子也会触发 `tools/change`（ScopedLayers 的
 * onChange 就 emit 这个事件，dsh-tools/lib/index.js:410-412），所以这个回环
 * 必须靠 record.syncing 挡掉 —— 否则每挂一个影子就排一次同步，同步又挂影子，
 * 无限循环。同步期间来的事件全部丢弃，因为 syncShadows 自己就是全量对齐。
 */
function scheduleResync() {
  if (resyncTimer) return
  resyncTimer = setTimeout(() => {
    resyncTimer = null
    for (const record of [...attached.values()]) {
      if (record.dead || record.syncing) continue
      const slim = !effective(record.sid).tools
      // 精简模式下要跟着工具表增删影子；完整模式下表变了不用管。
      if (!slim) continue
      try { syncShadows(record, record.agent, true) } catch { /* 忽略 */ }
    }
  }, 0)
  if (typeof resyncTimer?.unref === 'function') resyncTimer.unref()
}

/* ───────────────────────── 确定性工具 ───────────────────────── */

const TOOL_DESCRIPTION = `把一段话往「人的方向」掰一点点（鱼群拓扑文风优化器）。

做的事只有三件：
1. 在句首加一次犹豫（「……」「嗯」），只在需要的时候，不是每句都加
2. 在句尾挂一个没用的小尾巴（啊 / 啦 / 嘛 / 的；「吧」只挂在建议句上），正反两遍扫描，让犹豫按邻居传开
3. （max 档）塞一句废话

它不重写句子、不改数字、不碰代码块 / 行内代码 / URL / 路径 / 表格 / 标题 / 列表。

Use it when a draft reads like a report and should read like a person. Do NOT use it on
code, log output, tables, or anything the user asked to keep formal.

- strength: off | light（默认）| normal | max
- seed: 同一个 seed + 同一段文字 → 同一个结果，可复现
- format: text（默认）| json（多给一份统计，含 uselessness「无用度」）`

function toneTool() {
  return {
    name: 'wenfeng_tone',
    description: TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要掰的那段话。整段传进来，不要自己先切句。' },
        strength: { type: 'string', enum: ['off', 'light', 'normal', 'max'], description: '掰多少。不传就用 light。' },
        seed: { type: 'number', description: '随机种子；同一个 seed 给同一个结果。不传用 7。' },
        format: { type: 'string', enum: ['text', 'json'], description: 'text 直接给掰过的文字；json 额外给统计。' },
        protect: { type: 'boolean', description: '默认 true：跳过代码块、行内代码、URL、路径、表格、标题、列表。' },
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
    execute: async (args) => {
      const src = String(args?.text ?? '')
      if (!src.trim()) return { ok: false, text: '没有收到文字（text 是空的）。' }
      const strength = LEVELS[args?.strength] ? args.strength : 'light'
      const seed = Number.isFinite(args?.seed) ? args.seed : 7
      const { text, stats } = applyTone(src, { strength, seed, protect: args?.protect !== false })
      if (args?.format === 'json') {
        return { ok: true, text: JSON.stringify({ text, stats }, null, 2) }
      }
      return { ok: true, text }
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

  // 每个会话按自己的设置挂上（提示词 / 工具 / 摘声明）。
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
        return sendJson(res, 200, {
          ok: true,
          rev: REV,
          session: sid,
          ...stateOf(sid),
          tones: toneOptions(),
        })
      }

      if (req.method === 'POST' && path === '/state') {
        const body = await readBody(req)
        const sid = String(body?.session ?? '')
        if (!sid) return sendJson(res, 400, { ok: false, error: '缺少 session' })
        const next = patchState(sid, { tools: body?.tools, tone: body?.tone })
        applyToSession(sid)
        return sendJson(res, 200, { ok: true, session: sid, ...next, tones: toneOptions() })
      }

      // 诊断用：问「这个 agent 现在实际看得见几条工具声明、其中几条是精简影子」。
      // 走 definitions()（= view().visible，影子已经生效），绝不碰
      // selectExecutor —— 那玩意儿在 executor 缺席时会抛，诊断路由不该崩。
      if (req.method === 'GET' && path === '/check') {
        const sid = url.searchParams.get('session') || ''
        const inspect = (agent) => {
          const record = attached.get(sessionIdOf(agent))
          let names = null
          let error = null
          try {
            names = (agent.ctx?.tools?.definitions(agent) ?? []).map((d) => d?.name).filter((n) => typeof n === 'string')
          } catch (e) { error = String(e?.message ?? e) }
          const shadows = [...(record?.shadows?.keys() ?? [])]
          return {
            session: sessionIdOf(agent),
            state: stateOf(sessionIdOf(agent)),
            // slim 表示「工具定义语句」开关关着，此时每个可见工具都该是影子
            slim: !effective(sessionIdOf(agent)).tools,
            shadowCount: shadows.length,
            shadows,
            toolCount: names ? names.length : null,
            tools: names,
            error,
          }
        }
        if (!sid) {
          return sendJson(res, 200, { ok: true, rev: REV, agents: [...(agentsCtx?.agents?.list?.() ?? [])].map(inspect) })
        }
        const agent = agentsCtx ? findAgent(agentsCtx, sid) : undefined
        if (!agent) return sendJson(res, 200, { ok: false, rev: REV, reason: 'no live agent for session' })
        return sendJson(res, 200, { ok: true, rev: REV, ...inspect(agent) })
      }

      if (req.method === 'POST' && path === '/preview') {
        const body = await readBody(req)
        const src = String(body?.text ?? '')
        if (!src.trim()) return sendJson(res, 200, { ok: false, error: '没有文字' })
        const strength = LEVELS[body?.strength] ? body.strength : 'light'
        const seed = Number.isFinite(body?.seed) ? body.seed : 7
        const { text, stats } = applyTone(src, { strength, seed })
        return sendJson(res, 200, { ok: true, text, stats, original: src })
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
