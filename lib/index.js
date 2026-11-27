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

export const name = 'dsh-wenfeng'

const HERE = dirname(fileURLToPath(import.meta.url))
const STATE_FILE = process.env.DSH_WENFENG_STATE || join(HERE, '..', 'state.json')

const TONE_SECTION = 'wenfeng:tone'
const TONE_SECTION_ORDER = 921
// 热更新/重装时用来查面板拿到的到底是不是新代码
const REV = 'deslop-v4'

/* ───────────────────── 档位（下拉里的选项） ───────────────────── */

/**
 * 每档 = 一节系统提示词。提示词是「怎么写」的规矩，确定性工具只做机械清理；
 * 两者分工：提示词管新写的，工具管已经写好的。
 *
 * 提示词里的统计数字都来自参考工程的语料统计，保留数字是因为它比形容词有用 ——
 * 「句长中位 53-56 字」「必须/应当 0.56‰」是可以照着写的，而「写得自然点」不是。
 */
const MODES = {
  office: {
    prompt: `## 写办公文档（文风插件 · 去 AI 味）

这一节只管**怎么写**，不管写什么。事实、数字、单位名、时间一律以用户给的为准；
没给的写【待补：xx】占位，绝不编。

### 一、真实公文长什么样（102 万字语料统计）
- 平均句长 53-56 字，长句接近一半。**公文最强的语言指纹不是排比，是「A、B、C、D」并列枚举**，顿号密度是自媒体的四到五倍。
- 「必须 / 应当」密度只有 0.56-0.58‰：一篇 3000 字里出现一两次，不是每段都有。
- 依据式开头（「根据……要求」）只占 6-8%；75-87% 自然收束，「请遵照执行」类不到 2%。
- 60-72% 的公文**完全不用百分比**（经验总结 100%、工作方案 80%、调研报告 51%）。
- 分析类小标题平均 17 字、自己承载观点；业务类小标题 4-8 字。

### 二、必须清掉的七种痕迹
1. **意义膨胀**：重要里程碑、重大而深远、充分彰显、历史性突破 → 写清这件事具体改变了什么、谁受益。
2. **假深刻动词链**：推动、促进、助力、彰显、赋能、夯实、筑牢连发 → 一句里最多留一个，其余换成具体动作和对象。
3. **模糊主体**：相关部门、有关方面、有关单位 → 写出具体单位；用户没给就问，或者写【待补：责任单位】。
4. **规则三连**：硬凑「一是 / 二是 / 三是」→ 有几件事写几件。
5. **同义词轮换**：同一个东西换三种说法（工作 / 任务 / 事项）→ 全文叫一个名字。
6. **元话语**：下面从三个方面展开、综上所述、由此可见 → 直接说事。
7. **万能结论**：谱写新篇章、提供坚强保障、注入强劲动力、奠定坚实基础 → 落到下一步具体任务、报送节点、完成时限。

### 三、判断强度只对得上事实
事情做到哪一步就说哪一步：已启动正在开展 → 有序推进 → 取得进展初见成效 → 取得明显成效形成机制 → 重大突破历史性成就。**没有证据不许往上跳一级。**

### 四、收尾
不要默认收在口号上。可以收在：下一步做什么、什么时间报什么、还剩什么问题。多数公文就是这么收的。

### 五、口气
- 少用「我们坚信」「必将」，用「将」「计划」「拟」。
- 不写「在当今时代」「随着……的不断发展」这种开头，直接进事。
- 中英文之间加半角空格；术语保持官方写法（LLM 不写成「大模型 llm」）；日期写「2026 年 2 月 26 日」。
- 用户明确说要通知 / 请示 / 批复这类法定文书时，格式照规定办；本节只管语言。

### 六、交给工具
写完可以调 \`wenfeng_deslop\` 过一遍：它会做机械清理（删引导语和推导句、规整标点）并给出体检清单。清单里剩下的（模糊主体、意义膨胀、万能结论）只能自己改写，工具不会替你编事实。`,
  },
  novel: {
    prompt: `## 写小说（文风插件 · 去 AI 味）

核心一句：**保留竖屏节奏、直给情绪、留住爽虐张力，只清真 AI 腔**。
不追求严肃文学，也不为「文学性」把短段合成书面长句。

### 〇、先记住三条铁律（违反任何一条都比不改更糟）

1. **能说出这句为什么假，才动手。** 说不出具体理由（「读着像 AI」不算理由）就原样留着。
   宁可留下三句可疑的，不要改坏一句好的。
2. **不编。** 不新增原文没有的动作、对话、反应、心理、围观者、数据。
   「展开交锋」指的是把原文已经写了但一笔带过的东西写清楚，不是自己造一段戏。
3. **不机械展开「不是 A，而是 B」。** 这是正常中文修辞，不是 AI 腔。
   「他不是别人，是他亲哥」机械展开成「他他亲哥」，「不是怕她，是怕她真的会动手」
   展开成「怕她真的会动手」—— 主语没了，意思变了。
   只有整句就是在空转（没有主语、没有具体所指）时才精简，且精简后必须能读懂。

改完自己回读一遍：**每一句都能指出对应原文的哪一句**。指不出来的，就是你自己编的，删掉。

### 一、表达层
- 竖屏短段是正常形态（中位 20-27 字）：一句一段、对白、吐槽、反转各自成段，不要强行合并成书面复句。
- **身体反应的判断不是「删」，而是「删了会不会少东西」**：指节泛白、摩挲杯沿这类，
  如果它是全场唯一交代情绪的地方，删了就空了 —— 留着；如果同一段里已经直写了情绪、
  台词也够硬，那它就是重复，可以删。**不要在全文里逐词清剿，换个部位再写一遍更糟。**
- 声口按身份、场合、意图区分。狠话、直球摊牌、吐槽符合处境就保留，别改成晦涩的文学腔。
- 删掉脱离角色视角的说明文（作者跳出来解释设定）—— 这是少数可以确定删的类别。

### 二、用笔层（篇幅落在哪儿）
先定这场戏要让读者体验什么（打脸 / 反制 / 升温 / 立钩 / 破局 / 关系翻转）。
- 过场水戏（赶路、寒暄、办手续、无关景物）可以压 —— 但**压不等于删**，把「怎么过去的」交代清楚一句即可。
- 关键交锋被概述（「三言两语谈妥」「众人纷纷震惊」）：**只有原文前后已经铺了筹码和态度时**，
  才能把已有信息摆开；原文没写的不许脑补。
- 情绪原地打转（连续三段换词复述同一委屈）：删掉复述，只留推动下一步选择的那一拍。
- 只见结果不见触发：恢复前文**已经写过**的承接；没写过的先不写。

### 三、故事层（改稿权限）
可以直接做：修表达、删复述、恢复已有前情、把已写但含糊的地方写清楚。
**必须先问作者**：新增动机、证据、人物身份、能力或事件；改变决定、胜负、关系走向、揭露时机、结局。
短篇高频引擎（偷听撞破、反派自爆、围观打脸、明确触发后快速决裂）和长篇金手指爽点是题材约定，不要按现实主义或办案标准判假。

### 四、这些是 AI 腔（认出来，但改法要保守）
- **空转的否定翻转**：「没有 X，没有 Y，只有 Z」。注意 —— 有主语、有具体所指的
  「不是 A，而是 B」是**正常修辞**，参照铁律 3，不要碰。
- **万能声线**：「声音不大，却不容置疑」「平静得像在宣判」「带着一丝不易察觉」——
  删掉的是那个**态度标签**（不容置疑 / 不易察觉），台词和动作本身留着。
- **公文推导链**：「这意味着」「由此可见」「真正重要的是」——
  删的时候必须留住后面的实义分句。「这意味着他必须往前走」→「他必须往前走」是对；
  「这意味着什么？」「由此可见端倪。」删完就剩「什么？」「端倪。」，**这种不许删**。
- **抽象收束**：「命运的齿轮开始转动」「这一夜注定无人入眠」「才刚刚开始」——
  只有整句都是这个的时候才整句拿掉；「所有人都震惊了，命运的齿轮开始转动」
  只去掉后半句，**震惊那件事要留着**。
- **模板比喻**：「如潮水般涌来」「仿佛整个世界失去了颜色」—— 换成贴合角色手边处境的短画面。换不出更好的就留着，不同义轮换更糟。
- **滥用引号强调**普通名词（「机会」「答案」「蜕变」）。
- 通用短语（微微 / 淡淡 / 缓缓 / 一丝 / 深吸一口气 / 脸色一变 / 瞳孔一缩）：
  **单用合法，连刷扎堆才改**，不要逐词清剿。

### 五、不做的
- 不靠加微动作、粗话、硬造冲突制造「真人感」。
- 不机械执行「只展示不说明」、固定句长或固定删减率。
- **不为了「节奏感」把完整句子剁成三五字残句。**
- 保留「……」和「——」，这是网文正常标点，别改掉。

### 六、交给工具
写完可以调 \`wenfeng_deslop\`（mode=novel）过一遍：它只做**能百分百确定安全**的机械清理
（删空转引导语、整句纯套话），其余一律只报清单不动手。
清单里只报不改的项（微动作、套词、比喻密度、否定翻转）要自己读上下文决定，**多数情况下正确答案是不改**。`,
  },
}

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
  deslop: { strength: 'normal', punct: true, rules: { office: {}, novel: {} } },
}

/** 参数规整：只认认识的键，别的（比如旧版本的字段）一律丢掉。 */
function normalizeDeslop(raw) {
  const out = { strength: 'normal', punct: true, rules: { office: {}, novel: {} } }
  if (!raw || typeof raw !== 'object') return out
  if (STRENGTH_IDS.includes(raw.strength)) out.strength = raw.strength
  if (typeof raw.punct === 'boolean') out.punct = raw.punct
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
  const out = { tools: true, tone: 'off', deslop: normalizeDeslop(raw?.deslop) }
  if (typeof raw?.tools === 'boolean') out.tools = raw.tools
  if (typeof raw?.tone === 'string' && (raw.tone === 'off' || MODES[raw.tone])) out.tone = raw.tone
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
  if (patch?.deslop && typeof patch.deslop === 'object') {
    // 深合并：面板一次只改一个开关，不能把别的开关一起冲掉。
    const cur = stateOf(sid).deslop
    const next = { ...cur, rules: { office: { ...cur.rules.office }, novel: { ...cur.rules.novel } } }
    if (patch.deslop.strength !== undefined) next.strength = patch.deslop.strength
    if (patch.deslop.punct !== undefined) next.punct = patch.deslop.punct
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
let resyncTimer = null

function sessionIdOf(agent) {
  return agent?.id ?? agent?.sessionId ?? agent?.session?.id
}

/** 该会话现在的「有效」设置。 */
function effective(sid) {
  return stateOf(sid)
}

/** 档位提示词 + 当前档位（强度）的一句说明。 */
function promptFor(state) {
  const mode = MODES[state.tone]
  if (!mode) return null
  const strength = state.deslop?.strength ?? 'normal'
  const note = strength === 'light'
    ? '> 当前档位：**轻**。只提示，不动用户已经写好的句子。'
    : strength === 'max'
      ? '> 当前档位：**强**。允许拆句、合句、重写整段；事实、数字、人物行为一律不动。'
      : '> 当前档位：**中**。可以删掉明显的空话，句子骨架别动。'
  return `${mode.prompt}\n\n${note}`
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
    // 当前挂着的提示词/工具是按什么形态注册的。光看 dispose 是否存在不够 ——
    // 重新挂的时候新旧两个都会在。
    toneToolKey: 'none',
    promptKey: '',
    tone: 'off',
    dead: false,
    dispose() {
      if (record.dead) return
      record.dead = true
      clearGate(record)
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

      // 2. 文风提示词：跟着 tone + 强度走（工具不在这里管，见第 3 段）
      const prompt = promptFor(state)
      const promptKey = prompt ? `${state.tone}:${state.deslop?.strength ?? 'normal'}` : 'off'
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

做三件事：
1. 体检：按这一档的规则扫一遍，列出哪里像机器写的（规则名、命中数、每千字密度、原文片段）
2. 机械清理：删掉能安全删的空话（引导语、推导句、套话收尾、公文结尾），规整标点（省略号 / 破折号 / 引号）
3. 返回改后文字 + 剩下的问题清单 —— 清单里那些（模糊主体、意义膨胀、微动作复读）只能自己按上下文改，工具不替你编事实

档位：
- light：一个字都不改，只出体检清单
- normal（默认）：删空话，不动句子骨架
- max：连否定翻转、万能结尾一起处理，可能整句删

不改代码块、行内代码、URL、路径、表格、HTML 注释；台词里的口语（小说档）默认也不动。

Use it when a draft reads machine-written, and the user wants it to sound human. Pass the
whole passage, not one sentence at a time. Do NOT use it on code, logs, or legal text that
must stay verbatim.

- mode: office（公文/报告/总结/方案）| novel（小说/网文/短篇）；不传就用本会话选的那档
- strength: light | normal | max
- punct: 是否规整标点（默认 true）
- rules: 关掉个别检查项，例如 {"office":{"percent":false}}
- format: text（默认）| json（额外给完整统计和体检清单）`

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

/** 面板要的元信息：档位、强度、当前档位的检查项清单。 */
function metaFor(state) {
  const mode = MODES[state.tone] ? state.tone : null
  return {
    tones: toneOptions(),
    strengths: Object.entries(STRENGTHS).map(([id, s]) => ({ id, label: s.label, labelEn: s.labelEn, hint: s.hint, hintEn: s.hintEn })),
    rules: mode ? ruleGroups(mode) : [],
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
        const state = stateOf(sid)
        return sendJson(res, 200, { ok: true, rev: REV, session: sid, ...state, ...metaFor(state) })
      }

      if (req.method === 'POST' && path === '/state') {
        const body = await readBody(req)
        const sid = String(body?.session ?? '')
        if (!sid) return sendJson(res, 400, { ok: false, error: '缺少 session' })
        const next = patchState(sid, { tools: body?.tools, tone: body?.tone, deslop: body?.deslop })
        applyToSession(sid)
        return sendJson(res, 200, { ok: true, session: sid, ...next, ...metaFor(next) })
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
