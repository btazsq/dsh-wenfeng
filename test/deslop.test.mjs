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
  console.log(`${cond ? 'PASS' : 'FAIL'} ${label}${detail ? `  ${detail}` : ''}`)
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

  const n = applyDeslop(NOVEL_BAD, { mode: 'novel', strength: 'normal' })
  hasNot('#3 novel normal drops 这意味着', n.text, '这意味着')
  has('#3 novel normal keeps the punch line', n.text, '他一掌击碎测力碑')
  ok('#3 novel normal lowers score', n.stats.after.aiScore < n.stats.before.aiScore,
    `${n.stats.before.aiScore} -> ${n.stats.after.aiScore}`)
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

/* ── #4 max：动结构，但只删命中的那个分句，不毁句子 ── */
{
  const n = applyDeslop(NOVEL_BAD, { mode: 'novel', strength: 'max' })
  hasNot('#4 novel max drops 命运的齿轮', n.text, '命运的齿轮')
  has('#4 novel max keeps the action that preceded it', n.text, '所有人都震惊了')
  // 单独成段、整句都是套话的，整句删掉才对（长度闸 + 白名单收尾词双保险）。
  hasNot('#4 novel max drops a pure-boilerplate paragraph', n.text, '这一夜注定无人入眠')
  // 否定翻转现在只报不改（见 #4c），原文必须一字不动。
  has('#4 novel max leaves negate-then-flip alone', n.text, '不是他不想赢，而是他输不起')
  // 引导语能安全删掉时才删。
  has('#4 novel max drops the lead-in and keeps the rest', n.text, '他必须往前走')
  hasNot('#4 novel max lead-in is gone', n.text, '这意味着')

  const o = applyDeslop(OFFICE_BAD, { mode: 'office', strength: 'max' })
  hasNot('#4 office max drops the boilerplate ending', o.text, '谱写高质量发展新篇章')
  has('#4 office max keeps the lead-in clause', o.text, '我单位将以此次工作为契机')
}

/* ── #4c 反例回归：这些句子机器猜错一次就毁原意，必须一字不动 ──
 * 每一条都是实测过的坏结果（旧版 `notis` 用 to:'$1' 机械展开造成的）：
 *   他不是别人，是他亲哥   → 他他亲哥           主语重复
 *   这不是退让，是等一个机会 → 这等一个机会       主语错位
 *   「不是怕她，是怕她真的会动手」 → 怕她真的会动手 丢掉主体，意思变了
 * 「这意味着什么？」「由此可见端倪。」删引导语会剩「什么？」「端倪。」。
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
    // 长度闸：句子够长就说明后面挂着真事，套话词对上了也不许整句删。
    '命运的齿轮，从他出生那天起就咬得死死的。',
    '这一夜注定不平凡，他杀了人。',
  ]
  for (const src of untouched) {
    const r = applyDeslop(src, { mode: 'novel', strength: 'max', punct: false })
    check(`#4c untouched: ${src}`, r.text, src)
  }

  // 整句就是套话的，删掉才对 —— 守卫不是为了把功能关掉。
  for (const src of ['这一夜，注定无人入眠。', '命运的齿轮，已经开始转动。', '新的篇章，就要开始了。']) {
    const r = applyDeslop(src, { mode: 'novel', strength: 'max', punct: false })
    check(`#4c pure boilerplate dropped: ${src}`, r.text, '')
  }

  // 能安全删的仍要删。
  const ok = applyDeslop('这意味着他必须往前走。', { mode: 'novel', strength: 'max', punct: false })
  check('#4c safe lead-in still dropped', ok.text, '他必须往前走。')

  const mid = applyDeslop('所有人都震惊了，命运的齿轮开始转动。', { mode: 'novel', strength: 'max', punct: false })
  has('#4c real clause survives', mid.text, '所有人都震惊了')
  hasNot('#4c grand summation dropped', mid.text, '命运的齿轮')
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

function makeCtx(sid) {
  const own = new Map()
  const sections = new Map()
  return {
    _own: own,
    _sections: sections,
    effect(fn) { const off = fn(); return off },
    on(ev, cb) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(cb); return () => {} },
    agents: { get: () => undefined, list: () => [] },
    webServer: server,
    systemPrompt: { section(s) { sections.set(s.name, s); return () => sections.delete(s.name) }, tools() { return () => {} } },
    tools: {
      register(def) { own.set(def.name, def); return () => own.delete(def.name) },
      restrict() { return () => {} },
      definitions: () => [...globals.values(), ...[...own.values()]],
      view: () => ({ visible: new Map([...globals, ...own]) }),
    },
  }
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
  hasNot('#11 preview actually rewrote', full.text, '命运的齿轮')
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

/* ── #12 工具定义 ── */
{
  const sid = 'sess-tool'
  await call('POST', '/api/wenfeng/state', { session: sid, tone: 'office' })
  // 工具注册在 agent 上，这里直接问引擎本身的行为等价物
  const r = applyDeslop(OFFICE_BAD, { mode: 'office', strength: 'normal' })
  ok('#12 engine result is usable as tool text', r.text.length > 0)
  ok('#12 export name is stable', name === 'dsh-wenfeng', name)
}

rmSync(dir, { recursive: true, force: true })
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
