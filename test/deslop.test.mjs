// deslop-v1 的行为测试：去 AI 味引擎 + 面板参数 + HTTP 往返。
//
// 三类回归点：
//   1. 保护性：代码块 / 行内代码 / URL / 表格 / HTML 注释一个字都不许动。
//   2. 档位语义：light 一个字都不改，normal 只删空话，max 才动句子结构；
//      台词里的口语（小说档）在 skipQuoted 处不动。
//   3. 参数：UI 上的勾选框一关，对应规则就真的不报了；参数按会话存、深合并不互相冲掉。
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'wf-deslop-'))
process.env.DSH_WENFENG_STATE = join(dir, 'state.json')
const { apply, name } = await import('../lib/index.js')
const {
  applyDeslop, lintText, normalizePunct, ruleGroups, defaultRules, resolveRules,
  maskQuoted, visibleLen, MODES, STRENGTHS,
} = await import('../lib/deslop.js')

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
  // 通过时不打 detail —— 那里面写的是失败原因，成功时打出来反而像报错。
  console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${!cond && detail ? `  ${detail}` : ''}`)
}
function has(label, haystack, needle) {
  ok(label, String(haystack).includes(needle), `missing ${JSON.stringify(needle)} in ${JSON.stringify(String(haystack).slice(0, 90))}`)
}
function hasNot(label, haystack, needle) {
  ok(label, !String(haystack).includes(needle), `unexpected ${JSON.stringify(needle)}`)
}

const OFFICE_BAD = `在当今时代，随着技术的不断发展，我单位紧紧围绕中心工作，凝心聚力、开拓创新，切实推动各项任务落地见效。

相关部门高度重视，充分彰显了重要里程碑意义。由此可见，我们必须进一步持续推进。

综上所述，我单位将以此次工作为契机，谱写高质量发展新篇章，为全局工作提供坚强保障。`

const NOVEL_BAD = `他一掌击碎测力碑，声音不大却带着不容置疑的力量。所有人都震惊了，命运的齿轮开始转动。

不是他不想赢，而是他输不起。这意味着他必须往前走。指尖轻轻摩挲着杯沿，指节泛白，他深吸一口气，仿佛整个世界都失去了颜色。

这一夜注定无人入眠。`

/* ── #1 保护性：这些内容一个字节都不许改 ── */
{
  const guard = [
    '跑一下 `npm run build -- --flag` 看看。',
    '',
    '```bash',
    'git log --since=1.1 --pretty=oneline',
    '```',
    '',
    '| a | b |',
    '|---|---|',
    '| 1 | 2 |',
    '',
    'https://example.com/a--b',
    '',
    '<!-- 去味:跳过 -->',
    '',
    '文件在 D:\\work\\a--b.md',
  ].join('\n')
  for (const mode of ['office', 'novel']) {
    const r = applyDeslop(guard, { mode, strength: 'max' })
    check(`#1 ${mode} bytes untouched`, r.text, guard)
    check(`#1 ${mode} changed flag`, r.stats.changed, false)
  }
  const p = normalizePunct('| a | b |\n|---|---|\n| 1 | 2 |')
  check('#1 table separator survives', p.text, '| a | b |\n|---|---|\n| 1 | 2 |')
}

/* ── #2 light：一个字都不改，只出清单 ── */
{
  for (const [mode, src] of [['office', OFFICE_BAD], ['novel', NOVEL_BAD]]) {
    const r = applyDeslop(src, { mode, strength: 'light', punct: false })
    check(`#2 ${mode} light text identical`, r.text, src)
    ok(`#2 ${mode} light still reports`, r.stats.findings.length > 0, `${r.stats.findings.length} findings`)
    ok(`#2 ${mode} light aiScore > 0`, r.stats.aiScore > 0, String(r.stats.aiScore))
  }
}

/* ── #3 normal：删空话但不破坏句子 ── */
{
  const r = applyDeslop(OFFICE_BAD, { mode: 'office', strength: 'normal' })
  hasNot('#3 office normal drops 由此可见', r.text, '由此可见')
  hasNot('#3 office normal drops 综上所述', r.text, '综上所述')
  has('#3 office normal keeps the real content', r.text, '我单位紧紧围绕中心工作')
  ok('#3 office normal lowers score', r.stats.after.aiScore < r.stats.before.aiScore,
    `${r.stats.before.aiScore} -> ${r.stats.after.aiScore}`)

  // 小说档从 v5 起**一个字都不改**：正文原样回，问题只进体检清单。
  // 理由是这些句子对不对完全取决于上下文，正则猜错一次就毁原意
  // （「他他亲哥」「怕她真的会动手」「什么？」都是实测过的坏结果）。
  const n = applyDeslop(NOVEL_BAD, { mode: 'novel', strength: 'normal' })
  check('#3 novel normal leaves the prose untouched', n.text, NOVEL_BAD)
  ok('#3 novel normal still reports problems', n.stats.findings.length >= 3,
    String(n.stats.findings.length))
  ok('#3 novel normal names the lead-in rule',
    n.stats.findings.some((f) => f.rule === 'report'), n.stats.findings.map((f) => f.rule).join(','))
}

/* ── #4b pureOnly：只删「整句都是口号」的分句 ──
 * 这条规则的边界是「删了会不会毁原意」，四类都必须守住：
 *   · 分句里还有实词 → 不动（删了就删掉真事）
 *   · 分句在句首 → 不动（删了主语就丢了）
 *   · 整句都是口号、删完一字不剩 → 保守放弃（visibleLen < 4 分支）
 *   · 只剩一个分句的句子 → 不动（删完不成句）
 */
{
  const cases = [
    ['我们凝心聚力、真抓实干，推动项目落地。', '实词还在'],
    ['他真抓实干，把道路修好了。', '句首是主语'],
    ['凝心聚力、真抓实干、走深走实。', '整句纯口号'],
    ['我们要提质增效。', '单分句'],
    ['A，提质增效，B。', '只一个命中分句'],
  ]
  for (const [src, why] of cases) {
    const r = applyDeslop(src, { mode: 'office', strength: 'normal' })
    check(`#4b pureOnly keeps it (${why})`, r.text, src)
  }

  const moved = applyDeslop('各部门要走深走实，提质增效。', { mode: 'office', strength: 'normal' })
  hasNot('#4b pureOnly drops the trailing pure slogan', moved.text, '提质增效')
  has('#4b pureOnly keeps the real clause', moved.text, '各部门要走深走实')
  ok('#4b no clauses are glued together', !moved.text.includes('走深走实为'), moved.text)

  // 删中间分句时，前后的逗号都得留着，不能把两个分句粘成一个。
  const mid = applyDeslop('下一步，我们将持续走深走实，提质增效，为高质量发展提供保障。', { mode: 'office', strength: 'normal' })
  hasNot('#4b middle clause dropped', mid.text, '提质增效')
  ok('#4b separator after 走深走实 survives', mid.text.includes('走深走实，'), mid.text)

  // light 档仍然一个字都不动，哪怕满篇口号。
  const lite = applyDeslop('凝心聚力、真抓实干、提质增效。', { mode: 'office', strength: 'light' })
  check('#4b light still touches nothing', lite.text, '凝心聚力、真抓实干、提质增效。')
}

/* ── #4 max：办公档 max 才动结构；小说档连 max 也不改写正文 ── */
{
  const n = applyDeslop(NOVEL_BAD, { mode: 'novel', strength: 'max' })
  check('#4 novel max still leaves the prose untouched', n.text, NOVEL_BAD)
  ok('#4 novel max still reports', n.stats.findings.length > 0, String(n.stats.findings.length))
  ok('#4 novel max changes nothing', n.stats.changed === false, String(n.stats.changed))

  const o = applyDeslop(OFFICE_BAD, { mode: 'office', strength: 'max' })
  hasNot('#4 office max drops the boilerplate ending', o.text, '谱写高质量发展新篇章')
  has('#4 office max keeps the lead-in clause', o.text, '我单位将以此次工作为契机')
}

/* ── #4c 反例回归：这些句子机器猜错一次就毁原意，必须一字不动 ──
 * 每一条都是实测过的坏结果（旧版引擎造成的）：
 *   他不是别人，是他亲哥   → 他他亲哥           主语重复
 *   这不是退让，是等一个机会 → 这等一个机会       主语错位
 *   「不是怕她，是怕她真的会动手」 → 怕她真的会动手 丢掉主体，意思变了
 * 「这意味着什么？」「由此可见端倪。」删引导语会剩「什么？」「端倪。」。
 * 整句套话（「这一夜，注定无人入眠。」）现在也只是报、不删 —— 单句成段时
 * 删一半等于抹掉落点，交给提示词那一半去处理。
 */
{
  const untouched = [
    '他不是别人，是他亲哥。',
    '这不是退让，是等一个机会。',
    '人群安静下来。不是怕她，是怕她真的会动手。',
    '不是因为天冷，是因为心冷。',
    '他不是不想赢，是输不起。',
    '这意味着什么？',
    '由此可见端倪。',
    '这是命运的齿轮。',
    '他这一夜注定要失眠，但他不在乎。',
    '声音不大，却平静得像在宣判。',
    '命运的齿轮，从他出生那天起就咬得死死的。',
    '这一夜注定不平凡，他杀了人。',
    '这一夜，注定无人入眠。',
    '命运的齿轮，已经开始转动。',
    '新的篇章，就要开始了。',
    '这意味着他必须往前走。',
    '所有人都震惊了，命运的齿轮开始转动。',
  ]
  for (const src of untouched) {
    const r = applyDeslop(src, { mode: 'novel', strength: 'max', punct: false })
    check(`#4c untouched: ${src}`, r.text, src)
  }

  // 这些句子仍然要被点名（不改，但要报出来 —— 体检清单是这一档的主要产出）。
  for (const src of ['这一夜，注定无人入眠。', '命运的齿轮，已经开始转动。']) {
    const r = applyDeslop(src, { mode: 'novel', strength: 'max', punct: false })
    ok(`#4c reported: ${src}`, r.stats.findings.some((f) => f.rule === 'abstract'),
      r.stats.findings.map((f) => f.rule).join(','))
  }
  for (const src of ['这意味着他必须往前走。']) {
    const r = applyDeslop(src, { mode: 'novel', strength: 'max', punct: false })
    ok(`#4c reported lead-in: ${src}`, r.stats.findings.some((f) => f.rule === 'report'),
      r.stats.findings.map((f) => f.rule).join(','))
  }
  {
    const src = '所有人都震惊了，命运的齿轮开始转动。'
    const r = applyDeslop(src, { mode: 'novel', strength: 'max', punct: false })
    ok('#4c reported grand summation', r.stats.findings.some((f) => f.rule === 'abstract'),
      r.stats.findings.map((f) => f.rule).join(','))
  }
}

/* ── #5 台词里的口语不动（skipQuoted） ── */
{
  const line = '「不是我不去，是我去不了。」他说。'
  const r = applyDeslop(line, { mode: 'novel', strength: 'max', punct: false })
  check('#5 dialogue untouched', r.text, line)
  ok('#5 maskQuoted hides dialogue', visibleLen(maskQuoted(line).replace(/\u0001/g, '')) < visibleLen(line))
}

/* ── #6 规则开关：关掉就不报，也不改 ── */
{
  const off = { office: { percent: false } }
  const src = '今年完成率 92%，满意度 87%，覆盖 65%，增长 12%。'
  ok('#6 percent reported when on', lintText(src, { mode: 'office' }).findings.some((f) => f.rule === 'percent'))
  ok('#6 percent silent when off', !lintText(src, { mode: 'office', rules: off }).findings.some((f) => f.rule === 'percent'))
  // 分档形状 { office: {...} } 也要认（面板 POST 传的就是这个）
  ok('#6 percent silent when off (per-mode shape)', !lintText(src, { mode: 'office', rules: { office: { percent: false } } }).findings.some((f) => f.rule === 'percent'))

  const allOff = {}
  for (const g of ruleGroups('office')) allOff[g.id] = false
  const quiet = lintText(OFFICE_BAD, { mode: 'office', rules: allOff })
  check('#6 all rules off means no findings', quiet.findings.length, 0)
  check('#6 all rules off means score 0', quiet.aiScore, 0)

  check('#6 defaultRules covers every group', Object.keys(defaultRules('office')).sort(), ruleGroups('office').map((g) => g.id).sort())
  check('#6 unknown rule override ignored', resolveRules('office', { nope: false }).nope, undefined)
}

/* ── #7 分词/分档元信息 ── */
{
  check('#7 modes exposed', Object.keys(MODES), ['office', 'novel'])
  check('#7 strengths exposed', Object.keys(STRENGTHS), ['light', 'normal', 'max'])
  for (const mode of ['office', 'novel']) {
    const groups = ruleGroups(mode)
    ok(`#7 ${mode} has rules`, groups.length >= 8, String(groups.length))
    ok(`#7 ${mode} rules all have labels`, groups.every((g) => g.label && g.hint && typeof g.hard === 'boolean'))
  }
}

/* ── #8 标点规整 ── */
{
  const p = normalizePunct('他说...然后走了--真的走了……「引用」')
  has('#8 ellipsis unified', p.text, '……')
  has('#8 dash unified', p.text, '——')
  hasNot('#8 no bare triple dots left', p.text, '...')
  const curly = normalizePunct('「他说」', { quoteMode: 'curly' })
  check('#8 curly quotes optional', curly.text, '“他说”')
  check('#8 keep quotes by default', normalizePunct('「他说」').text, '「他说」')
  // 行内代码里的 -- 不许被改成 ——
  const c = normalizePunct('跑 `a--b` 看看')
  has('#8 inline code preserved', c.text, '`a--b`')
}

/* ── #9 引擎边界 ── */
{
  check('#9 empty stays empty', applyDeslop('', { mode: 'office' }).text, '')
  check('#9 unknown mode falls back to office', applyDeslop('文本', { mode: 'nope' }).stats.mode, 'office')
  check('#9 unknown strength falls back to normal', applyDeslop('文本', { strength: 'nope' }).stats.strength, 'normal')
  const long = `${OFFICE_BAD}\n`.repeat(20)
  const r = applyDeslop(long, { mode: 'office', strength: 'normal' })
  ok('#9 idempotent enough', r.stats.changed)
  const again = applyDeslop(r.text, { mode: 'office', strength: 'normal' })
  ok('#9 second pass finds less', again.stats.after.aiScore <= r.stats.after.aiScore,
    `${r.stats.after.aiScore} -> ${again.stats.after.aiScore}`)
}

/* ── #10 HTTP：面板拿到的元信息 ── */
const listeners = new Map()
const server = { routes: [], register(r) { this.routes.push(r); return () => {} } }
const globals = new Map([
  ['read', { name: 'read', description: '读文件', parameters: { type: 'object', properties: {} }, output: { schema: { type: 'object' }, render: () => [] }, execute: async () => ({ ok: true }) }],
])

// 技能注册表：和真的一样，同层同名先到先得、后来者拿空 disposer。
const skillLayers = new Map()

function makeSkills() {
  const own = new Map()
  return {
    _own: own,
    register(def) {
      if (own.has(def.name)) return () => {}
      own.set(def.name, def)
      return () => { own.delete(def.name) }
    },
    list: () => [...own.values()],
  }
}

function makeCtx(sid) {
  const own = new Map()
  const sections = new Map()
  const skills = makeSkills()
  const ctx = {
    _own: own,
    _sections: sections,
    _skills: skills,
    effect(fn) { const off = fn(); return off },
    on(ev, cb) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(cb); return () => {} },
    agents: { get: () => undefined, list: () => [] },
    webServer: server,
    skills,
    systemPrompt: { section(s) { sections.set(s.name, s); return () => sections.delete(s.name) }, tools() { return () => {} } },
    tools: {
      register(def) { own.set(def.name, def); return () => own.delete(def.name) },
      restrict() { return () => {} },
      definitions: () => [...globals.values(), ...[...own.values()]],
      view: () => ({ visible: new Map([...globals, ...own]) }),
    },
  }
  return ctx
}

apply({ inject(_n, cb) { cb(makeCtx('__root__')) }, on(ev, cb) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(cb); return () => {} }, effect(fn) { return fn() } }, {})

async function call(method, url, body) {
  const route = server.routes.find((r) => r.path === '/api/wenfeng')
  const res = { code: 0, body: null, setHeader() {}, end(b) { this.body = b ? JSON.parse(b) : null } }
  const buf = body ? Buffer.from(JSON.stringify(body)) : null
  const req = {
    method, url, headers: {},
    on(ev, cb) { if (ev === 'data' && buf) cb(buf); if (ev === 'end') cb() },
  }
  await route.handler(req, res)
  return res.body
}

{
  const sid = 'sess-panel'
  const initial = await call('GET', `/api/wenfeng/state?session=${sid}`)
  ok('#10 rev is current', initial.rev.startsWith('deslop-'), initial.rev)
  check('#10 default tone', initial.tone, 'off')
  check('#10 default strength', initial.deslop.strength, 'normal')
  check('#10 default punct', initial.deslop.punct, true)
  check('#10 tone options', initial.tones.map((o) => o.id), ['off', 'office', 'novel'])
  check('#10 strength options', initial.strengths.map((o) => o.id), ['light', 'normal', 'max'])
  check('#10 no rules while off', initial.rules, [])

  const on = await call('POST', '/api/wenfeng/state', { session: sid, tone: 'office' })
  check('#10 tone saved', on.tone, 'office')
  ok('#10 rules listed for the mode', on.rules.length >= 8, String(on.rules.length))
  ok('#10 rules carry hints', on.rules.every((r) => r.label && r.hint))

  const tuned = await call('POST', '/api/wenfeng/state', { session: sid, deslop: { strength: 'max', punct: false } })
  check('#10 strength saved', tuned.deslop.strength, 'max')
  check('#10 punct saved', tuned.deslop.punct, false)
  check('#10 tone not clobbered', tuned.tone, 'office')

  const ruleOff = await call('POST', '/api/wenfeng/state', { session: sid, deslop: { rules: { office: { percent: false } } } })
  check('#10 rule override saved', ruleOff.deslop.rules.office.percent, false)
  check('#10 other rules untouched', Object.keys(ruleOff.deslop.rules.office).length, 1)
  check('#10 strength survived deep merge', ruleOff.deslop.strength, 'max')
  check('#10 other mode bucket untouched', ruleOff.deslop.rules.novel, {})

  // 切档不能把参数冲掉
  const switched = await call('POST', '/api/wenfeng/state', { session: sid, tone: 'novel' })
  check('#10 switching mode keeps deslop params', switched.deslop.strength, 'max')
  check('#10 switching mode keeps office overrides', switched.deslop.rules.office.percent, false)
  ok('#10 rules now for novel', switched.rules.length >= 8)

  // 状态真的落盘了
  const disk = JSON.parse(readFileSync(process.env.DSH_WENFENG_STATE, 'utf8'))
  check('#10 state file version', disk.version, 2)
  check('#10 state file saved session', disk.sessions[sid].tone, 'novel')

  // 别的会话不受影响
  const other = await call('GET', '/api/wenfeng/state?session=other')
  check('#10 other session has defaults', [other.tone, other.deslop.strength], ['off', 'normal'])
}

/* ── #11 HTTP：preview 三种用法 ── */
{
  const sid = 'sess-preview'
  await call('POST', '/api/wenfeng/state', { session: sid, tone: 'novel', deslop: { strength: 'max' } })

  const full = await call('POST', '/api/wenfeng/preview', { session: sid, text: NOVEL_BAD })
  ok('#11 preview ok', full.ok === true)
  check('#11 preview uses session mode', full.mode, 'novel')
  check('#11 preview uses session strength', full.strength, 'max')
  // 小说档只体检：正文原样回来，改动数为 0。
  check('#11 preview leaves novel prose alone', full.text, NOVEL_BAD)
  check('#11 preview echoes original', full.original, NOVEL_BAD)
  ok('#11 preview has findings', Array.isArray(full.stats.findings), String(full.stats.findings.length))

  const lintOnly = await call('POST', '/api/wenfeng/preview', { session: sid, text: NOVEL_BAD, lintOnly: true })
  check('#11 lintOnly leaves text alone', lintOnly.lint.findings.length > 0, true)
  check('#11 lintOnly has no rewritten text', lintOnly.text, undefined)

  const punctOnly = await call('POST', '/api/wenfeng/preview', { session: sid, text: '他说...走了--算了' })
  has('#11 punctOnly normalizes', punctOnly.text, '……')

  const empty = await call('POST', '/api/wenfeng/preview', { session: sid, text: '   ' })
  check('#11 empty preview rejected', empty.ok, false)

  const override = await call('POST', '/api/wenfeng/preview', { session: sid, text: NOVEL_BAD, mode: 'office', strength: 'light' })
  check('#11 preview can override mode', override.mode, 'office')
  check('#11 preview can override strength', override.strength, 'light')
  check('#11 override light changes nothing', override.text, NOVEL_BAD)

  const perRule = await call('POST', '/api/wenfeng/preview', { session: sid, text: NOVEL_BAD, lintOnly: true, rules: { novel: { abstract: false } } })
  ok('#11 preview rules override works', !perRule.lint.findings.some((f) => f.rule === 'abstract'))
}

/* ── #13 写作参数：真的进了系统提示词，也真的按会话存 ──
 * 这一组防的是「面板上有参数、但改了什么也没发生」：
 * 参数必须出现在拼出来的提示词里，关掉的检查项必须从自查段消失。
 */
{
  const { buildPrompt, defaultParams, normalizeParams, paramMeta } = await import('../lib/prompt.js')

  // 两档的默认提示词都能拼出来，且不留未替换的占位符。
  for (const mode of ['office', 'novel']) {
    const groups = ruleGroups(mode)
    const text = buildPrompt(mode, defaultParams(mode), {
      strength: 'normal',
      rules: groups.map((g) => g.id),
      ruleLabels: groups,
    })
    ok(`#13 ${mode} prompt is non-empty`, text.length > 500, String(text.length))
    hasNot(`#13 ${mode} prompt has no leftover placeholder`, text, '{{')
    for (const g of groups) has(`#13 ${mode} prompt checks ${g.id}`, text, g.label)
    has(`#13 ${mode} prompt points at the tool`, text, 'wenfeng_deslop')
  }

  // 参数改了就真的改提示词 —— 这是「参数不是摆设」的核心断言。
  const base = buildPrompt('novel', defaultParams('novel'), { strength: 'normal' })
  const first = buildPrompt('novel', { ...defaultParams('novel'), pov: 'first' }, { strength: 'normal' })
  ok('#13 novel pov=first changes the prompt', first !== base)
  has('#13 novel pov=first says 第一人称', first, '第一人称')
  const mystery = buildPrompt('novel', { ...defaultParams('novel'), genre: 'mystery' }, { strength: 'normal' })
  ok('#13 novel genre=mystery changes the prompt', mystery !== base)
  const paranoid = buildPrompt('novel', { ...defaultParams('novel'), bias: 'paranoid' }, { strength: 'normal' })
  ok('#13 novel bias=paranoid changes the prompt', paranoid !== base)
  has('#13 novel bias=paranoid mentions 偏执', paranoid, '偏执')

  // 具体到办公档：文种、篇幅、序号习惯三条都要有独立差别。
  const documentBase = buildPrompt('office', defaultParams('office'), { strength: 'normal' })
  const notice = buildPrompt('office', { ...defaultParams('office'), docType: 'notice' }, { strength: 'normal' })
  ok('#13 office docType=notice changes the prompt', notice !== documentBase)
  const long = buildPrompt('office', { ...defaultParams('office'), len: 'long' }, { strength: 'normal' })
  ok('#13 office len=long changes the prompt', long !== documentBase)

  // 关掉的检查项不再要求自查（关了还提示等于没关）。
  const only = buildPrompt('novel', defaultParams('novel'), {
    strength: 'normal',
    rules: ['notis'],
    ruleLabels: ruleGroups('novel'),
  })
  has('#13 remaining rule still listed', only, '不是A而是B')
  // 只看「自查」那一段：正文里本来就会提到这些毛病，不能拿它当断言对象。
  const checklist = only.slice(only.indexOf('### 写完自查'))
  hasNot('#13 disabled rule dropped from checklist', checklist, '对称排比')
  hasNot('#13 disabled rule dropped from checklist 2', checklist, '镜头式开头')

  // 提示词驱动的核心：小说正文必须体现节拍 / 卡普曼三角 / 偏见理论。
  has('#13 novel body mentions 刺激反应单元', base, '刺激反应')
  has('#13 novel body mentions 卡普曼三角', base, '卡普曼')
  has('#13 novel body mentions 偏见', base, '偏见')
  has('#13 novel body requires triangle rotating twice', base, '两次')
  // 新增：开头告诉模型它的通病是「正确客观却没情绪」，并且有 AI 易写崩防坑段。
  has('#13 novel body names the AI failure mode', base, '没有情绪')
  has('#13 novel body has pitfall section', base, '写崩')
  has('#13 novel body forbids plain narration', base, '严禁')
  // 办公正文不应泄漏小说理论。
  hasNot('#13 office body has no novel theory leak', documentBase, '卡普曼')

  // 力度说明也要跟着变。
  const light = buildPrompt('novel', defaultParams('novel'), { strength: 'light' })
  has('#13 strength note follows the setting', light, '「轻」')

  // 非法值退回缺省，不会把提示词拼出空洞。
  check('#13 bad param falls back', normalizeParams('novel', { pov: 'nope', slang: 'yes' }),
    defaultParams('novel'))
  const defs = paramMeta('novel')
  ok('#13 meta exposes labels but not the prompt text',
    defs.every((d) => d.label && d.hint && d.text === undefined && d.onText === undefined),
    JSON.stringify(defs.map((d) => d.id)))
}

/* ── #13b HTTP：参数经面板往返，深合并不冲掉别的档 ── */
{
  const sid = 'sess-params'
  await call('POST', '/api/wenfeng/state', { session: sid, tone: 'novel' })
  const meta = await call('GET', `/api/wenfeng/state?session=${sid}`)
  ok('#13b params listed for the mode', meta.params.length >= 5, String(meta.params.length))
  ok('#13b params carry labels', meta.params.every((p) => p.label && p.hint))
  check('#13b params carry no prompt text', meta.params.every((p) => p.text === undefined), true)

  const a = await call('POST', '/api/wenfeng/state', { session: sid, deslop: { params: { novel: { pov: 'first' } } } })
  check('#13b param saved', a.deslop.params.novel.pov, 'first')
  const b = await call('POST', '/api/wenfeng/state', { session: sid, deslop: { params: { novel: { genre: 'mystery' } } } })
  check('#13b earlier param survives', b.deslop.params.novel.pov, 'first')
  check('#13b new param applied', b.deslop.params.novel.genre, 'mystery')

  // 切到办公档改参数，不能把小说档的桶冲掉。
  await call('POST', '/api/wenfeng/state', { session: sid, tone: 'office' })
  const c = await call('POST', '/api/wenfeng/state', { session: sid, deslop: { params: { office: { docType: 'notice' } } } })
  check('#13b office param saved', c.deslop.params.office.docType, 'notice')
  check('#13b novel bucket untouched', c.deslop.params.novel.pov, 'first')
  check('#13b strength untouched by params', c.deslop.strength, 'normal')

  // 非法参数一律不落盘。
  const d = await call('POST', '/api/wenfeng/state', { session: sid, deslop: { params: { office: { docType: 'nope', bogus: 1 } } } })
  check('#13b invalid param rejected', d.deslop.params.office.docType, 'general')
  check('#13b unknown param dropped', d.deslop.params.office.bogus, undefined)
}

/* ── #14 技能：形状合法、正文可用、提示词指向它 ── */
{
  const { SKILL_INFO, buildSkill } = await import('../lib/skill.js')
  const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
  for (const mode of ['office', 'novel']) {
    const info = SKILL_INFO[mode]
    const def = buildSkill(mode)
    ok(`#14 ${mode} name is kebab-case`, NAME.test(def.name), def.name)
    check(`#14 ${mode} info name matches`, def.name, info.name)
    ok(`#14 ${mode} description non-empty`, def.description.length > 20, String(def.description.length))
    ok(`#14 ${mode} whenToUse present`, typeof def.whenToUse === 'string' && def.whenToUse.length > 10)
    // dsh-skill 的 validateDefinition 要求 source / content 都是 string
    check(`#14 ${mode} source`, def.source, 'dsh-wenfeng')
    ok(`#14 ${mode} content is a real manual`, def.content.length > 1500, String(def.content.length))
    ok(`#14 ${mode} content has headings`, (def.content.match(/^## /gm) ?? []).length >= 5)
    ok(`#14 ${mode} content has no template left`, !/\{\{|\}\}/.test(def.content))
    // 技能正文不含会话参数 —— 它可能被全局兜底挂载，写死参数就会串味
    ok(`#14 ${mode} content has no per-session value`, !/第一人称|第三人称全知/.test(def.content) || mode === 'novel')
  }
  // 提示词：给了 skill 就有「深度手册」一节，没给就没有
  const { buildPrompt: bp, defaultParams: dp } = await import('../lib/prompt.js')
  const withSkill = bp('novel', dp('novel'), { skill: SKILL_INFO.novel })
  has('#14 prompt points at skill', withSkill, 'wenfeng-novel')
  has('#14 prompt says how to load', withSkill, '`skill`')
  const without = bp('novel', dp('novel'), { skill: null })
  hasNot('#14 no skill section when absent', without, '深度手册')
  // 这一节要排在「交给工具」之前，别把结尾的顺序搞乱
  ok('#14 skill section before tool section', withSkill.indexOf('深度手册') < withSkill.indexOf('### 交给工具'))
  // 手册里要有「AI 易踩坑校准」和「输出前自检清单」两块，这是效果的关键。
  const novelSkill = buildSkill('novel').content
  ok('#14 novel skill has AI pitfall calibration', novelSkill.includes('AI 易踩坑') || novelSkill.includes('AI 的天性'))
  ok('#14 novel skill has output checklist', novelSkill.includes('输出前自检清单'))
  ok('#14 novel skill keeps beats/triangle/bias', /刺激反应/.test(novelSkill) && /卡普曼/.test(novelSkill) && /偏见/.test(novelSkill))
}

/* ── #12 工具定义 ── */
{
  const sid = 'sess-tool'
  await call('POST', '/api/wenfeng/state', { session: sid, tone: 'office' })
  // 工具注册在 agent 上，这里直接问引擎本身的行为等价物
  const r = applyDeslop(OFFICE_BAD, { mode: 'office', strength: 'normal' })
  ok('#12 engine result is usable as tool text', r.text.length > 0)
  ok('#12 export name is stable', name === 'dsh-wenfeng', name)
}

/* ── #15 面板：长面板要能滚能折叠 ── */
{
  const clientSrc = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  ok('#15 panel has a scrollable body', clientSrc.includes("'data-wf-body'"))
  ok('#15 panel body scrolls (overflow-y in css)', /\[data-wf-body\][^}]*overflow-y:\s*auto/.test(clientSrc))
  ok('#15 panel is a flex column so header stays pinned', /\[data-wenfeng-panel\][^}]*display:\s*flex[^}]*flex-direction:\s*column/.test(clientSrc))
  ok('#15 a Collapsible component exists', /function Collapsible\(/.test(clientSrc))
  // 参数区的四大块都要各自折叠，长面板默认不会一屏铺满。
  const groups = (clientSrc.match(/h\(Collapsible,/g) || []).length
  ok('#15 params use collapsible groups', groups >= 3, String(groups))
  ok('#15 writing params open by default', /h\(Collapsible, \{ title: t\('params'\), defaultOpen: true \}/.test(clientSrc))
}

/* ── #16 去 AI 味负面清单：提示词与手册都要有，且原理论不被删 ── */
{
  const { buildPrompt, defaultParams } = await import('../lib/prompt.js')
  const { buildSkill } = await import('../lib/skill.js')
  const base = buildPrompt('novel', defaultParams('novel'), { strength: 'normal' })
  // 新负面清单的四条要点都要出现在提示词里
  has('#16 prompt has negative-list heading', base, '去 AI 味、去文青腔、写活人')
  has('#16 prompt bans physiology dump', base, '生理词典')
  has('#16 prompt caps inner monologue', base, '不超过 2 句')
  has('#16 prompt bans literary ending', base, '文艺腔升华')
  has('#16 prompt bans coined words', base, '生造词')
  // 原有理论必须还在（「不要删掉之前的」）
  has('#16 prompt keeps beats', base, '刺激反应')
  has('#16 prompt keeps triangle', base, '卡普曼')
  has('#16 prompt keeps bias', base, '偏见')
  has('#16 prompt keeps pitfall section', base, '写崩')
  has('#16 prompt keeps ending reminder', base, '滔滔江水')

  const novelSkill = buildSkill('novel').content
  ok('#16 skill has negative-list', novelSkill.includes('去 AI 味、去文青腔、写活人'))
  ok('#16 skill bans physiology dump', novelSkill.includes('生理词典'))
  ok('#16 skill keeps beats/triangle/bias', /刺激反应/.test(novelSkill) && /卡普曼/.test(novelSkill) && /偏见/.test(novelSkill))
}

/* ── #17 小说档提示词瘦身：屏蔽办公向 section，可恢复 ── */
{
  // attachCraftAssemble/isOfficeNoise 是内部函数，这里通过源码契约 + 规则复现来验证，
  // 避免为它拉起一个假的 cordis ctx。
  const src = readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  ok('#17 registers assemble hook', src.includes("'system-prompt/assemble'"))
  ok('#17 disposes hook on sync', /record\.disposeAssemble\?\.\(\)/.test(src))
  ok('#17 only masks in novel mode', /state\.tone === 'novel'/.test(src))
  ok('#17 hook is a waterfall (calls next)', /await next\(\)/.test(src))
  // 名单里必须真的包含典型的办公向 section
  ok('#17 masks plan policy', src.includes("'plan:policy'"))
  ok('#17 masks team policy', src.includes("'team:policy'"))
  ok('#17 masks deliverable refs', src.includes("'ui:deliverable-file-references'"))
  // 绝不能把核心身份 / 自己的文风节屏蔽掉（「不能删除原有」的底线）
  const maskBlock = src.slice(src.indexOf('CRAFT_MASK_EXACT'), src.indexOf('function isOfficeNoise'))
  ok('#17 does not mask harness identity', !maskBlock.includes('harness:identity'))
  ok('#17 does not mask own tone section', !maskBlock.includes('wenfeng:tone'))
}

rmSync(dir, { recursive: true, force: true })
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
