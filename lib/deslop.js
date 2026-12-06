/**
 * dsh-wenfeng / deslop —— 去 AI 味引擎（确定性那一半）
 *
 * 这一半负责「能机械判定的部分」：找出机器腔的固定形态，能安全删的删掉、
 * 能安全换的换掉，剩下的列成体检清单交回给模型。真正动句子的是另一半
 * （系统提示词里那一节），因为删哪一句、改成什么，只有读了上下文才知道。
 *
 * 参考工程（都是公开仓库，规则从它们蒸馏，不是照抄）：
 *   公文：larashero3-dotcom/lieflat-gongwen —— 102 万字公话语料的统计结论
 *         （依据式开头仅 6-8%、75-87% 自然收束、「必须/应当」0.56-0.58‰、
 *         顿号枚举是公文最强语言指纹、60-72% 完全不用百分比）
 *         Liuxiangjian-ai/official-document-skill V1.3 —— humanizer 二次审稿七查
 *         （意义膨胀 / 假深刻动词链 / 模糊主体 / 规则三连 / 同义词轮换 / 元话语 / 万能结论）
 *   小说：zenstory-ai/oh-story-claudecode 的 story-deslop —— 三层诊断
 *         （表达层 / 用笔层 / 故事层）与 check-ai-patterns.js 的检测类别
 *   通用：ai-zixun/humanizer-zh —— 中文去 AI 味八条（翻译腔、空泛大词、
 *         机械结构、中文节奏、标点排版、术语统一、判断强度）
 *
 * 两条设计约束：
 *   1. **light 档一个字都不动**，只出体检清单。原因：删句子这种事，机器猜错
 *      一次就把用户的原意毁了，而「先让我看看哪里像 AI」永远是有用的。
 *   2. **不动受保护的内容**：代码块、行内代码、URL、路径、表格、HTML 注释。
 *      小说档额外把成对引号里的台词排除在「否定翻转 / 引号强调」之外 ——
 *      台词里「不是 A，是 B」是正常的辩解和反问，不是机器腔。
 */

const ESC = /[.*+?^${}()|[\]\\]/g

function escapeRe(s) {
  return s.replace(ESC, '\\$&')
}

/* ───────────────────────── 基础工具 ───────────────────────── */

const CJK_OR_WORD = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaffA-Za-z0-9]/g

/** 可见字数：只数汉字 / 字母 / 数字，标点和空白不算。密度都用它当分母。 */
export function visibleLen(text) {
  const m = String(text ?? '').match(CJK_OR_WORD)
  return m ? m.length : 0
}

const QUOTE_PAIRS = [
  ['「', '」'],
  ['『', '』'],
  ['“', '”'],
  ['‘', '’'],
  ['"', '"'],
]

const QUOTE_RES = QUOTE_PAIRS.map(
  ([open, close]) => new RegExp(escapeRe(open) + '[^' + escapeRe(close) + '\\n]*' + escapeRe(close), 'g')
)

/**
 * 把成对引号里的内容（含引号）换成等长的占位符。
 * 等长很重要：改写时要靠偏移量回原文切，短一个字符就切歪。
 */
export function maskQuoted(text) {
  let out = String(text ?? '')
  for (const re of QUOTE_RES) out = out.replace(re, (m) => '\u0001'.repeat(m.length))
  return out
}

const FENCE_LINE = /^\s*(?:```|~~~)/
const TABLE_LINE = /^\s*\|/
const HTML_COMMENT_LINE = /^\s*<!--/
const IMAGE_LINE = /^\s*!\[/
const BARE_URL_LINE = /^\s*(?:https?:\/\/|www\.)\S+\s*$/
const BARE_PATH_LINE = /^\s*(?:\.{0,2}\/|~\/|[A-Za-z]:\\|\\\\\S+)\S*\s*$/

/** 整行别动：表格、HTML 注释、图片、裸链接、纯路径。 */
export function isProtectedLine(line) {
  return TABLE_LINE.test(line) || HTML_COMMENT_LINE.test(line) || IMAGE_LINE.test(line) ||
    BARE_URL_LINE.test(line) || BARE_PATH_LINE.test(line)
}

/** 把一段话拆成句子；分隔符留在句尾。 */
function splitSentences(line) {
  const out = []
  const re = /([^。！？!?\n]+)([。！？!?]*)/g
  let m
  while ((m = re.exec(line)) !== null) {
    if (m[0] === '') break
    out.push({ body: m[1], sep: m[2] })
  }
  return out
}

/** 一句里有几个有内容的分句。 */
function countClauses(body) {
  return body.split(/[，,；;]/).filter((c) => visibleLen(c) > 0).length
}

/**
 * 删分句：按逗号 / 分号把一句切开，命中 re 的那个分句丢掉，其余原样拼回去。
 *
 * 为什么不整句删：一句里常是「具体的事，+ 一句套话」。
 * 「所有人都震惊了，命运的齿轮开始转动」整句删掉会把真事一起删没；
 * 只删后半句才对。反过来「由此可见，必须……」的引导语在开头，同理。
 * 命中后剩下半句什么都不是（删完为空 / 极短）就放手不删，留给模型判断。
 */
function dropClauses(line, re, opts = {}) {
  const parts = splitSentences(line)
  let dropped = 0
  const kept = []
  for (const part of parts) {
    if (visibleLen(part.body) === 0) {
      kept.push(part)
      continue
    }
    const clauses = part.body.split(/([，,；;])/)
    const keptClauses = []
    let localDropped = 0
    for (let i = 0; i < clauses.length; i += 2) {
      const text = clauses[i]
      const sep = clauses[i + 1] ?? ''
      re.lastIndex = 0
      if (text.trim() && re.test(text)) {
        // 句首分句一律留着。它承载主语和话题：
        //   「他这一夜注定要失眠，但他不在乎」删掉前半句只剩「但他不在乎」；
        //   「这是命运的齿轮」删掉就什么都不剩。
        // 机器不知道前半句是空话还是全部内容，所以让句首那格永远安全。
        //
        // 例外：pureOnly 的规则不吃这道守卫。它自己那道闸更严（分句除了套话
        // 一个字都不剩才删），已经能保住「我单位凝心聚力、真抓实干」这类带主语的
        // 句首。而公文里「凝心聚力、真抓实干，全力推动项目建设」的句首恰恰就是
        // 纯口号，让守卫挡掉等于把这一类全放过去了。
        if (i === 0 && !opts.pureOnly) {
          keptClauses.push(text, sep)
          continue
        }
        // pureOnly：只有这个分句除了套话一个字都不剩才删。
        // 分句里还有实词就留着 —— 「真抓实干，推动项目落地」删前一半就把事删没了。
        //
        // 必须把**所有**套话都剥掉再数（re 本身没有 /g，直接 replace 只换第一处，
        // 「凝心聚力、真抓实干」会剩「、真抓实干」4 个字，于是这句永远删不掉）。
        if (opts.pureOnly) {
          const global = new RegExp(re.source, 'g')
          const rest = text.replace(global, '').replace(/[的了是在和与及等、，,]/g, '')
          // 句首那格要求更严：剥完必须**一点都不剩**。
          // 「他真抓实干，把道路修好了」剥完剩一个「他」—— 只有 1 个字，
          // 按别的分句的 >=2 阈值会放行，然后把主语删掉，剩「把道路修好了」。
          // 句首残留的不管多短，都可能是主语或话题，一律保留。
          const limit = i === 0 ? 0 : 2
          if (visibleLen(rest) > limit) {
            keptClauses.push(text, sep)
            continue
          }
        }
        localDropped += 1
        // 只丢掉被删分句自己的那个分隔符，前一个必须留着。
        // 「走深走实，提质增效，为……」删中间那句，若连前面逗号一起 pop，
        // 剩下会粘成「走深走实为……」—— 两个分句粘一起，读起来是病句。
        // 末尾悬空的分隔符下面收尾时会统一裁掉，不用在这里处理。
        continue
      }
      keptClauses.push(text, sep)
    }
    if (localDropped === 0) {
      kept.push(part)
      continue
    }
    // 收尾：去掉末尾悬空的分隔符，再判断剩下的还够不够一句
    while (keptClauses.length && /^[，,；;]$/.test(keptClauses[keptClauses.length - 1] ?? '')) keptClauses.pop()
    const body = keptClauses.join('')
    // 删分句这一档**永远不整句删**。
    // 「这一夜注定无人入眠。」单独成段时，整句删掉等于把这一段的落点抹了；
    // 而「所有人都震惊了，命运的齿轮开始转动」只删后半句是对的。
    // 机器分不出「这句全是空话」和「这句就是全部内容」，所以宁可留着报给模型看
    // —— 体检清单里照样会点名，人（或模型）读了上下文再决定，比机器一删一个准。
    if (visibleLen(body) < 4) {
      kept.push(part)
      continue
    }
    dropped += localDropped
    kept.push({ body, sep: part.sep })
  }
  if (dropped === 0) return { line, count: 0 }
  return { line: kept.map((p) => p.body + p.sep).join(''), count: dropped }
}

/** 在一行上做一次替换；可以跳过引号内的位置，也可以按捕获组回填。 */
function rewrite(line, re, repl, opts = {}) {
  const masked = opts.skipQuoted ? maskQuoted(line) : line
  const matches = []
  re.lastIndex = 0
  let m
  while ((m = re.exec(masked)) !== null) {
    if (m[0] === '') {
      re.lastIndex += 1
      continue
    }
    matches.push({ start: m.index, end: m.index + m[0].length, groups: m.slice(0) })
  }
  if (matches.length === 0) return { line, count: 0 }
  let done = 0
  // 从后往前替换，前面的下标就不会被改动影响。
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const { start, end, groups } = matches[i]
    const replacement = typeof repl === 'function'
      ? repl(line.slice(start, end), groups)
      : String(repl).replace(/\$(\d)/g, (_all, n) => groups[Number(n)] ?? '')
    // minClause：替换完这一格还剩几个字。
    // 删引导语是安全的（「由此可见，必须…」），但「这意味着什么？」删完只剩
    // 「什么？」，疑问句就废了。所以按分句量一下，剩不到三个字就这一处不删。
    if (opts.minClause) {
      const clauseStart = Math.max(...['，', ',', '；', ';', '。', '！', '？', '!', '?', '\n']
        .map((c) => line.lastIndexOf(c, start - 1)), -1) + 1
      const ends = ['，', ',', '；', ';', '。', '！', '？', '!', '?', '\n']
        .map((c) => line.indexOf(c, end))
        .filter((n) => n >= 0)
      const clauseEnd = ends.length ? Math.min(...ends) : line.length
      const candidate = line.slice(clauseStart, start) + replacement + line.slice(end, clauseEnd)
      if (visibleLen(candidate) < opts.minClause) continue
    }
    matches[i].applied = true
    done += 1
    // 逐个回填：后面的（下标更大的）已经处理过，直接拼。
    matches[i].replacement = replacement
  }
  let acc = ''
  let cursor = 0
  for (const mt of matches) {
    if (!mt.applied) continue
    acc += line.slice(cursor, mt.start) + mt.replacement
    cursor = mt.end
  }
  acc += line.slice(cursor)
  return { line: acc, count: done }
}

/* ───────────────────────── 公文 / 办公文档 ───────────────────────── */

/**
 * 每一条 = 一个「检查项」，也是 UI 上一个勾选框。
 *
 *   hits     纯计数用的正则（体检）
 *   fixes    能机械修的动作；min 说清至少哪一档才动
 *   hard     命中就算「该退回来重写」，不是仅供参考
 *   minHits / perKilo  两个门槛要同时过才算一条 finding（只有 count 不用密度）
 *
 * fixes 的三种写法：
 *   { kind: 'phrase', re, to, min, skipQuoted }   换掉/删掉命中片段，to 可为空串或 '$1'
 *   { kind: 'clause', re, min }                   删掉命中的那个分句（按逗号/分号切），
 *                                                同句里其他分句原样留着 ——
 *                                                「所有人都震惊了，命运的齿轮开始转动」只该删后半句
 *   { kind: 'sentence', re, min, maxChars }      整句删掉（整句都是套话时才用）
 *                                                maxChars 是长度闸：句子比它还长就
 *                                                说明后面挂着真事，不删
 */
const OFFICE_RULES = [
  {
    id: 'inflate',
    label: '意义膨胀',
    labelEn: 'Inflated significance',
    hint: '「重要里程碑」「充分彰显」「重大而深远」——普通事项写成了里程碑',
    hintEn: '"major milestone" / "fully demonstrates" — an errand dressed as history',
    weight: 3,
    hard: true,
    hits: [
      /重要里程碑|里程碑(?:意义|式)/g,
      /重大而深远|深远(?:意义|影响)|历史性(?:成就|跨越|突破|时刻)/g,
      /(?:标志|意味)着[^。！？!?，,\n]{0,12}(?:进入|迈入|开启|踏上)[^。！？!?，,\n]{0,12}(?:阶段|时代|征程)/g,
    ],
    fixes: [],
  },
  {
    id: 'chain',
    label: '假深刻动词链',
    labelEn: 'Verb chain',
    hint: '「推动、促进、助力、彰显、赋能」一串连发，动作很多，事情没有',
    hintEn: 'A run of push/facilitate/empower — motion without content',
    weight: 3,
    // 一句里挤进三个以上空转动词才算；单个「推动」是正常中文。
    counters: [
      { re: /推动|促进|助力|彰显|赋能|夯实|筑牢|激发|重塑|引领/g, perSentence: 3 },
    ],
    hits: [],
    fixes: [],
  },
  {
    id: 'vague',
    label: '模糊主体',
    labelEn: 'Vague subject',
    hint: '「相关部门」「有关方面」——谁负责？没了',
    hintEn: '"relevant departments" — who, exactly?',
    weight: 3,
    hard: true,
    hits: [
      /相关部门|有关方面|有关单位|相关单位|有关部门|有关人员|相关方面|相关部门和单位/g,
    ],
    // 不能替用户编单位名，只能提示补齐；这里一个字都不改。
    fixes: [],
  },
  {
    id: 'triple',
    label: '规则三连',
    labelEn: 'Rule of three',
    hint: '硬凑三项并列（一是…二是…三是…），实际只有两件事',
    hintEn: 'Forcing three parallel points when there are two',
    weight: 2,
    minHits: 1,
    hits: [
      /一是[^。！？!?\n]{2,40}二是[^。！？!?\n]{2,40}三是[^。！？!?\n]{2,60}/g,
    ],
    fixes: [],
  },
  {
    id: 'meta',
    label: '元话语',
    labelEn: 'Meta talk',
    hint: '「下面从三个方面展开」「综上所述」——在说文章本身，不在说事',
    hintEn: '"The following covers three aspects" — talking about the text, not the work',
    weight: 3,
    hard: true,
    hits: [
      /(?:下面|接下来|以下|本文)[^。！？!?\n，,]{0,12}(?:从|就)?[^。！？!?\n，,]{0,10}(?:方面|几点|三方面)[^。！？!?\n，,]{0,6}(?:展开|说明|谈|讲|讨论)/g,
      /综上所述|综上而言|总而言之|总的来说|不难看出|由此可见|可以看出/g,
    ],
    fixes: [
      { kind: 'phrase', re: /[，,]?(?:综上所述|综上而言|总而言之|总的来说|不难看出|由此可见)[，,]?/g, to: '', min: 'normal' },
      { kind: 'phrase', re: /(?:下面|接下来|以下|本文)[^。！？!?\n，,]{0,14}(?:展开|说明|谈一谈|讲讲|讨论)[^。！？!?\n，,]{0,2}[。：:，,]?/g, to: '', min: 'max' },
    ],
  },
  {
    id: 'ending',
    label: '万能结论',
    labelEn: 'Boilerplate ending',
    hint: '「谱写新篇章」「提供坚强保障」「注入强劲动力」——结尾没有落到事情上',
    hintEn: '"Write a new chapter" / "provide strong guarantees" — an ending that lands nowhere',
    weight: 3,
    hard: true,
    hits: [
      /(?:谱写|续写|书写)[^。！？!?\n]{0,14}新篇章/g,
      /提供[^。！？!?\n]{0,6}(?:坚强|有力|坚实)[^。！？!?\n]{0,4}保障/g,
      /(?:奠定|打下)[^。！？!?\n]{0,6}坚实基础/g,
      /注入[^。！？!?\n]{0,6}(?:强劲|强大|澎湃)[^。！？!?\n]{0,4}动力/g,
      /贡献[^。！？!?\n]{0,8}(?:更大|新的)?力量/g,
    ],
    fixes: [
      {
        kind: 'clause',
        re: /谱写[^。！？!?\n]{0,20}新篇章|提供[^。！？!?\n]{0,10}保障|奠定[^。！？!?\n]{0,10}基础|注入[^。！？!?\n]{0,10}动力|贡献[^。！？!?\n]{0,12}力量/,
        min: 'max',
      },
    ],
  },
  {
    id: 'translate',
    label: '翻译腔',
    labelEn: 'Translationese',
    hint: '「对于…来说」「围绕…展开」「使得…得以」「在…的背景下」',
    hintEn: '"As for X" / "revolving around" / "in the context of"',
    weight: 2,
    minHits: 4,
    perKilo: 5,
    hits: [
      /对于[^。！？!?\n，,]{1,14}来说/g,
      /围绕[^。！？!?\n，,]{1,14}(?:展开|进行|推进|布局)/g,
      /使得[^。！？!?\n，,]{1,14}得以/g,
      /在[^。！？!?\n，,]{1,16}的(?:背景|大背景|基础|前提|形势)下/g,
      /随着[^。！？!?\n，,]{1,16}的(?:不断|快速|持续|深入)?(?:发展|推进|深入|实施)/g,
    ],
    fixes: [
      { kind: 'phrase', re: /对于([^。！？!?\n，,]{1,14})来说[，,]?/g, to: '对$1来说，', min: 'max' },
    ],
  },
  {
    id: 'empty',
    label: '空泛套话',
    labelEn: 'Empty slogans',
    hint: '「凝心聚力」「走深走实」「提质增效」「责任担当」——四个字一个信息都没有',
    hintEn: 'Four-character slogans carrying zero information',
    weight: 2,
    minHits: 6,
    perKilo: 6,
    hits: [
      /凝心聚力|开拓创新|真抓实干|走深走实|提质增效|责任担当|闭环机制|久久为功|踔厉奋发|笃行不怠|钉钉子精神|抓铁有痕|踏石留印/g,
    ],
    fixes: [
      {
        // 只删「整句都是口号」的那种分句（pureOnly）。外面只要还挂着主语、动作、
        // 数字、单位，「真抓实干，推动项目落地」这种就得整句留着 —— 删了就是把
        // 真事删了。所以这条在 normal 档也敢开，靠 pureOnly 守住边界。
        kind: 'clause',
        re: /凝心聚力|开拓创新|真抓实干|走深走实|提质增效|责任担当|闭环机制|久久为功|踔厉奋发|笃行不怠|钉钉子精神|抓铁有痕|踏石留印/,
        min: 'normal',
        pureOnly: true,
      },
    ],
  },
  {
    id: 'modality',
    label: '程度虚词密集',
    labelEn: 'Filler intensifiers',
    hint: '「切实」「进一步」「不断」「持续」「全面」用得比正文还多',
    hintEn: 'More "further" and "comprehensively" than substance',
    weight: 1,
    minHits: 15,
    perKilo: 12,
    hits: [
      /切实|进一步|不断|持续|全面|深入|着力|扎实|有力|有效/g,
    ],
    fixes: [],
  },
  {
    id: 'percent',
    label: '百分比依赖',
    labelEn: 'Percent-heavy',
    hint: '真实公文 60-72% 完全不用百分比（经验总结 100%、工作方案 80%）',
    hintEn: 'Real documents mostly avoid percentages entirely',
    weight: 1,
    minHits: 4,
    perKilo: 3,
    hits: [/\d+(?:\.\d+)?%/g],
    fixes: [],
  },
]

/* ───────────────────────── 小说 / 网文 ───────────────────────── */

const NOVEL_RULES = [
  {
    id: 'notis',
    label: '不是A而是B',
    labelEn: 'Negate-then-flip',
    hint: '「不是 A，而是 B」「没有 X，没有 Y，只有 Z」——前面没有靶子就别否定',
    hintEn: '"Not A, but B" with nothing to correct',
    weight: 3,
    hard: true,
    hits: [
      /不是[^。！？!?\n，,]{1,24}[，,]\s*(?:而)?是[^。！？!?\n]{1,32}/g,
      /(?:没有[^。！？!?\n，,]{1,12}[，,]){2}/g,
    ],
    // 台词里的辩解「不是我不去，是我去不了」是正常口语，算正常中文。
    //
    // 这里**故意不给 fixes**。曾经用 `to:'$1'` 把「不是A，是B」机械展开成 B，
    // 结果中文直接崩：
    //   他不是别人，是他亲哥   → 他他亲哥        （主语重复）
    //   这不是退让，是等一个机会 → 这等一个机会    （主语错位）
    //   「不是怕她，是怕她真的会动手」 → 怕她真的会动手（丢掉主体，意思变了）
    // 这类句式对不对完全取决于上下文，正则判断不了，所以只报不改。
    fixes: [],
  },
  {
    id: 'voice',
    label: '万能声线',
    labelEn: 'Stock voice',
    hint: '「声音不大，却不容置疑」「平静得像在宣判」「带着一丝不易察觉」',
    hintEn: '"Quiet, yet brooking no argument" — an attitude label instead of the line',
    weight: 3,
    hard: true,
    hits: [
      /声音(?:并)?不[大高响亮][^。！？!?\n]{0,18}[却但偏]/g,
      /(?:语气|声音)[^。！？!?\n]{0,14}(?:平静|冷静|平淡|冷淡|淡漠|平直)[^。！？!?\n]{0,14}(?:像|仿佛|如同|好像)[^。！？!?\n]{0,16}(?:念|读|报|说|陈述|宣判|背诵)/g,
      /不容置疑|不容置喙|不易察觉|不易察觉的/g,
    ],
    fixes: [],
  },
  {
    id: 'report',
    label: '公文推导链',
    labelEn: 'Report-speak',
    hint: '「这意味着」「由此可见」「真正重要的是」「按照这个逻辑」',
    hintEn: '"This means that" / "what really matters is"',
    weight: 3,
    hard: true,
    hits: [
      /这意味着|也就是说|换句话说|由此可见|不难看出|真正重要的是|真正的问题在于|关键在于|按照这个逻辑|综上所述/g,
    ],
    // 曾经在这里挂过一条 phrase fix 专门删「这意味着」。删得对的时候确实对
    // （「这意味着他必须往前走」→「他必须往前走」），但同一台机器在疑问句上就是
    // 灾难：「这意味着什么？」→「什么？」「由此可见端倪。」→「端倪。」
    // 上下文决定删不删，正则决定不了 —— 全档改成只报不改。
    fixes: [],
  },
  {
    id: 'abstract',
    label: '抽象收束',
    labelEn: 'Grand summation',
    hint: '「命运的齿轮开始转动」「这一夜注定无人入眠」「才刚刚开始」',
    hintEn: '"The wheels of fate began to turn" — the narrator stamping the scene',
    weight: 3,
    hard: true,
    hits: [
      /命运[^。！？!?\n]{0,6}(?:齿轮|棋局)/g,
      /这一(?:夜|天|刻)[，,]?[^。！？!?\n]{0,8}注定/g,
      /(?:反击|复仇|较量|故事|一切|人生)[^。！？!?\n]{0,10}才刚刚开始/g,
      /前所未有的(?:决意|清醒|勇气|力量|恐惧|平静|信念)/g,
      /(?:新的|崭新的)(?:人生|篇章|旅程)[^。！？!?\n]{0,8}(?:开始|拉开|展开)/g,
    ],
    // 同样只报不改。曾经用 clause / sentence 两种 fix 删这些套话：
    //   所有人都震惊了，命运的齿轮开始转动 → 所有人都震惊了   （对的）
    //   他这一夜注定要失眠，但他不在乎       → 但他不在乎       （主语和事实一起没了）
    //   这是命运的齿轮                       → 空               （整句删，「这是」也是真事）
    // 前者能删对纯属运气，后者是必然事故。这一档一律交给提示词和人来判断。
    fixes: [],
  },
  {
    id: 'metaphor',
    label: '模板比喻',
    labelEn: 'Template metaphor',
    hint: '「如潮水般涌来」「仿佛整个世界失去颜色」「眼里淬了毒」',
    hintEn: '"Surged like a tide" / "as if the world lost its colour"',
    weight: 2,
    minHits: 3,
    perKilo: 2.5,
    hits: [
      /如潮水般|犹如疾风骤雨|仿佛整个世界|像是被抽走了?灵魂|眼里淬了毒|散发出?着?一股[^。！？!?\n]{0,10}的气息|冰冷的光|深邃而冰冷/g,
    ],
    fixes: [],
  },
  {
    id: 'micro',
    label: '微动作复读',
    labelEn: 'Micro-gesture loop',
    hint: '「指节泛白」「摩挲杯沿」「视线停半秒」——只贴情绪标签，不改任何后果',
    hintEn: 'Knuckles whitening — an emotion label that changes nothing',
    weight: 2,
    minHits: 5,
    perKilo: 5,
    hits: [
      /(?:指尖|指腹|手指|指节|手背|掌心|拳头|袖口|衣角|下唇|嘴唇|唇角|嘴角|眉头|眼底|眸光|目光|视线|肩膀|呼吸|喉结)[^。！？!?\n]{0,16}(?:轻轻|微微|缓缓|慢慢|悄然|无意识|下意识|攥紧|握紧|收紧|绞紧|按住|压住|泛白|发白|叩|敲|摩挲|抿紧|抿成|移开|垂下|躲开|停了?一下|顿了?一下)/g,
    ],
    fixes: [],
  },
  {
    id: 'cliche',
    label: '套词密度',
    labelEn: 'Stock vocabulary',
    hint: '「仿佛」「一丝」「深吸一口气」「缓缓」「嘴角勾起」成片出现',
    hintEn: 'Clouds of "as if", "a trace of", "drew a deep breath"',
    weight: 2,
    minHits: 8,
    perKilo: 12,
    hits: [
      /仿佛|犹如|宛若|如同/g,
      /一丝|一抹|些许|几分|隐约/g,
      /深吸一口气|缓缓|微微|轻轻|淡淡/g,
      /眼中闪过|嘴角勾起|眸光微微一闪|目光锐利|眼神锐利/g,
      /心中涌起|心头一震|心中一动|心下了然|心中暗道|心中一凛/g,
      /不知何时|唾手可得|难以言说/g,
    ],
    fixes: [],
  },
  {
    id: 'quote',
    label: '引号强调',
    labelEn: 'Quoted emphasis',
    hint: '给普通名词反复加引号（「机会」「答案」「蜕变」）',
    hintEn: 'Quoting ordinary nouns for emphasis',
    weight: 1,
    minHits: 8,
    perKilo: 4,
    hits: [/[“「][\u4e00-\u9fff]{1,4}[”」]/g],
    fixes: [],
  },
  {
    id: 'stutter',
    label: '电报体',
    labelEn: 'Telegraph prose',
    hint: '连续六个以上三五字短句、缺主语，像工单播报（竖屏正常短段不算）',
    hintEn: 'Six-plus fragment sentences in a row with no subject',
    weight: 2,
    stutter: { minRun: 6, maxSentence: 5 },
    hits: [],
    fixes: [],
  },
  {
    id: 'parallel',
    label: '对称排比',
    labelEn: 'Parallel symmetry',
    hint: '读着顺口、对仗、像格言的句子 —— 检测器最认的一条',
    hintEn: 'Neat, quotable, symmetric lines — the strongest single tell',
    weight: 3,
    hard: true,
    minHits: 3,
    perKilo: 3,
    hits: [
      // 「不是…就是…」「不…不…」这类对仗
      /不是[^。！？!?\n]{1,12}[，,]?\s*就是[^。！？!?\n]{1,12}/g,
      // 「A 需要 B，只需要 C」式的对称哲理句
      /[^。！？!?\n]{2,10}不需要[^。！？!?\n]{1,12}[，,]\s*[只需]{1,2}[^。！？!?\n]{1,12}/g,
      // 四字工整连排（AABB / 四字短语三个以上并用）
      /(?:[\u4e00-\u9fff]{2}[，、]){2,}[\u4e00-\u9fff]{2}(?:[，、][\u4e00-\u9fff]{2}){0,2}/g,
    ],
    fixes: [],
  },
  {
    id: 'inner',
    label: '内心总结句',
    labelEn: 'Narrator summary',
    hint: '「他知道…」「她看出…」「他意识到…是…」—— 替读者下结论，最高权重毒句',
    hintEn: '"He knew that..." — the narrator summing up for the reader',
    weight: 3,
    hard: true,
    minHits: 3,
    perKilo: 4,
    hits: [
      /(?:他|她|我)(?:心里|心中)?(?:知道|明白|清楚|懂得|看出|意识到|感觉到|察觉)[^。！？!?\n]{0,20}(?:是|不过|其实|那)/g,
      /(?:他|她|我)(?:知道|明白|清楚|懂得)[，,][^。！？!?\n]{2,24}$/gm,
    ],
    fixes: [],
  },
  {
    id: 'colon',
    label: '解释式冒号',
    labelEn: 'Explanatory colon',
    hint: '「他唯一确定的是：」—— 把结论单开一段，AI 的排版习惯',
    hintEn: 'Setting up a conclusion with a colon',
    weight: 2,
    minHits: 2,
    hits: [/(?:是|一句话|答案|结果|原因|理由|区别|问题)[：:](?:\s|$)/g],
    fixes: [],
  },
  {
    id: 'opening',
    label: '镜头式开头',
    labelEn: 'Camera opener',
    hint: '竖领子、拍尘土、深吸一口气、抬头看天 —— 开篇建立场景的模板动作',
    hintEn: 'Straightening the collar, dusting off, looking up at the sky',
    weight: 2,
    minHits: 2,
    hits: [
      /^\s*(?:他|她|我|那人|男人|女人)?\s*(?:伸手)?(?:整了整|拉了拉|竖了竖|理了理|掸了掸|拍了拍|深吸了一口气|抬头(?:看|望)了?(?:看|望)?(?:天|天空|远方|四周)|眯起(?:了)?眼(?:睛)?望)/gm,
    ],
    fixes: [],
  },
]

const RULES = { office: OFFICE_RULES, novel: NOVEL_RULES }

/* ───────────────────────── 档位元信息 ───────────────────────── */

export const MODES = {
  office: {
    label: '办公文档（去AI味）',
    labelEn: 'Office docs (de-AI)',
    hint: '公文、报告、总结、方案、汇报、邮件：拆套话、补事实、压判断强度',
    hintEn: 'Memos, reports, proposals: strip boilerplate, restore facts, tame the claims',
  },
  novel: {
    label: '小说（AI味自查 · 只体检不改写）',
    labelEn: 'Fiction (AI-tell self-check · report only)',
    hint: '提示词负责「怎么写」，这里只做写完后的 AI 味自查：列出可能写飘的地方，多数情况正确答案是不改',
    hintEn: 'The prompt drives the writing; this only self-checks for AI tells after the fact',
  },
}

export const STRENGTHS = {
  light: { label: '轻（只体检）', labelEn: 'Light (report only)', hint: '一个字都不改，只列出哪里像 AI', hintEn: 'Changes nothing; lists what reads like AI' },
  normal: { label: '中（删空话）', labelEn: 'Medium (drop filler)', hint: '删掉引导语、推导句这类能安全去掉的，句式不动', hintEn: 'Removes safely droppable filler; sentence shapes untouched' },
  max: { label: '强（改句式）', labelEn: 'Strong (reshape)', hint: '连否定翻转、万能结尾一起处理；原文备份好再用', hintEn: 'Also collapses negate-then-flip and boilerplate endings; back up first' },
}

const RANK = { light: 0, normal: 1, max: 2 }

/** 这一档的规则开关表：默认全开，overrides 里显式 false 才关。 */
export function defaultRules(mode) {
  const table = RULES[mode] ?? []
  const out = {}
  for (const r of table) out[r.id] = true
  return out
}

/**
 * 规则开关的两种写法都收：
 *   扁平  { percent: false }            —— 直接给某一档的开关表
 *   分档  { office: { percent:false } } —— 面板/POST 那边传过来的形状
 * 两种混着给也行，同名以分档里的为准。
 */
export function resolveRules(mode, overrides) {
  const out = defaultRules(mode)
  if (!overrides || typeof overrides !== 'object') return out
  for (const id of Object.keys(out)) {
    if (typeof overrides[id] === 'boolean') out[id] = overrides[id]
  }
  const bucket = overrides[mode]
  if (bucket && typeof bucket === 'object') {
    for (const id of Object.keys(out)) {
      if (typeof bucket[id] === 'boolean') out[id] = bucket[id]
    }
  }
  return out
}

/** 给 UI 用的规则清单（不带正则）。 */
export function ruleGroups(mode) {
  return (RULES[mode] ?? []).map((r) => ({
    id: r.id,
    label: r.label,
    labelEn: r.labelEn,
    hint: r.hint,
    hintEn: r.hintEn,
    hard: Boolean(r.hard),
  }))
}

/* ───────────────────────── 体检（只报不改） ───────────────────────── */

function countMatches(text, re) {
  re.lastIndex = 0
  let n = 0
  let m
  while ((m = re.exec(text)) !== null) {
    if (m[0] === '') {
      re.lastIndex += 1
      continue
    }
    n += 1
  }
  return n
}

/**
 * 连续短句计数：只数引号外的叙述句。
 * 台词成片短句是正常形态（竖屏网文就这么写），混进来会把体裁特征当成病。
 */
function stutterRuns(line, { minRun, maxSentence }) {
  const narrative = maskQuoted(line)
  const runs = []
  let run = 0
  for (const { body } of splitSentences(narrative)) {
    const len = visibleLen(body)
    if (len === 0) {
      run = 0
      continue
    }
    if (len <= maxSentence) {
      run += 1
      if (run === minRun) runs.push(run)
    } else {
      if (run >= minRun) runs[runs.length - 1] = run
      run = 0
    }
  }
  if (run >= minRun && runs.length && runs[runs.length - 1] < run) runs[runs.length - 1] = run
  return runs.length
}

/** 一句话里挤进 n 个以上空转动词才计数。 */
function countPerSentence(text, re, perSentence) {
  let hits = 0
  for (const { body } of splitSentences(text)) {
    const n = countMatches(body, re)
    if (n >= perSentence) hits += 1
  }
  return hits
}

/**
 * 体检：过一遍规则，出清单和 0-100 的「AI 味指数」（越高越像机器写的）。
 *
 * 这个分数是给人看的粗指标，不是 AIGC 检测器。它的意义只有一个：
 * 改之前和改之后各跑一次，看数字有没有降下来。
 */
export function lintText(text, opts = {}) {
  const mode = RULES[opts.mode] ? opts.mode : 'office'
  const enabled = resolveRules(mode, opts.rules)
  const src = String(text ?? '')

  // 只扫正文：代码块、表格、HTML 注释都不算字。
  const bodyLines = []
  let inFence = false
  for (const line of src.split('\n')) {
    if (FENCE_LINE.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence || isProtectedLine(line)) continue
    bodyLines.push(line)
  }
  const body = bodyLines.join('\n')
  const chars = visibleLen(body)
  const findings = []

  for (const rule of RULES[mode]) {
    if (enabled[rule.id] === false) continue
    let count = 0
    const samples = []

    if (rule.counters) {
      for (const c of rule.counters) count += countPerSentence(body, c.re, c.perSentence)
    }
    for (const re of rule.hits ?? []) {
      const local = countMatches(body, re)
      if (local > 0 && samples.length < 4) {
        re.lastIndex = 0
        let m
        let taken = 0
        while ((m = re.exec(body)) !== null && taken < 2) {
          if (m[0] === '') {
            re.lastIndex += 1
            continue
          }
          samples.push(m[0].replace(/\s+/g, ' ').trim().slice(0, 40))
          taken += 1
        }
      }
      count += local
    }
    if (rule.stutter) {
      let runs = 0
      for (const line of bodyLines) runs += stutterRuns(line, rule.stutter)
      count += runs
      if (runs > 0 && samples.length === 0) samples.push('连续短句')
    }

    if (count === 0) continue

    const perKilo = chars > 0 ? (count / chars) * 1000 : 0
    const hitGate = count >= (rule.minHits ?? 1)
    const densityGate = rule.perKilo ? perKilo >= rule.perKilo : true
    const qualifies = hitGate && densityGate
    findings.push({
      rule: rule.id,
      label: rule.label,
      labelEn: rule.labelEn,
      hint: rule.hint,
      hintEn: rule.hintEn,
      count,
      perKilo: Number(perKilo.toFixed(1)),
      severity: qualifies ? (rule.hard ? 'review' : 'advisory') : 'advisory',
      qualifies,
      samples,
    })
  }

  // 排序：该退回来重写的排前面，同级别按命中数。
  findings.sort((a, b) => {
    const sa = a.qualifies ? 2 : 1
    const sb = b.qualifies ? 2 : 1
    if (sa !== sb) return sb - sa
    return b.count - a.count
  })

  let score = 0
  for (const f of findings) {
    if (!f.qualifies) continue
    score += f.severity === 'review' ? 18 : 6
  }

  return {
    mode,
    chars,
    aiScore: Math.min(100, score),
    findings,
    clean: findings.every((f) => !f.qualifies),
  }
}

/* ───────────────────────── 标点规整 ───────────────────────── */

const ELLIPSIS_RE = /\.{3,}|。{3,}|…{2,}|…/g
const DASH_RE = /(?:—+[-—]*|-+—+[-—]*|--+)/g
const INLINE_CODE_OR_URL = /(`[^`\n]*`|https?:\/\/\S+|www\.\S+)/g
// 行内路径也要先挖出来：`D:\work\a--b.md` 里的 `--` 是文件名的一部分，不是破折号。
const INLINE_PATH_OR_URL = /(`[^`\n]*`|https?:\/\/\S+|www\.\S+|[A-Za-z]:\\[^\s，。；、）)】」"']+)/g

/**
 * 标点规整（比参考工程克制）：省略号统一成「……」、破折号统一成「——」、
 * 正文里的 markdown 分隔线删掉、公文档把「」『』换成中文弯引号。
 * 代码块、行内代码、URL、HTML 注释原样跳过。
 */
export function normalizePunct(text, opts = {}) {
  const quoteMode = opts.quoteMode === 'curly' ? 'curly' : 'keep'
  const src = String(text ?? '')
  const out = []
  let fence = false
  let changed = 0

  for (let line of src.split('\n')) {
    if (FENCE_LINE.test(line)) {
      fence = !fence
      out.push(line)
      continue
    }
    if (fence) {
      out.push(line)
      continue
    }
    if (HTML_COMMENT_LINE.test(line)) {
      out.push(line)
      continue
    }
    if (/^\s*-{3,}\s*$/.test(line)) {
      // 正文里的分隔线是排版痕迹，不是标点。整行丢掉。
      changed += 1
      continue
    }
    if (isProtectedLine(line)) {
      // 表格的 `|---|---|` 里也有一串连字符，但那是对齐语法，改了就散表。
      out.push(line)
      continue
    }

    let next = line
    // 行内代码 / URL 先挖出来，回来再填，免得把 `a--b` 改成 `a——b`。
    const holes = []
    next = next.replace(INLINE_PATH_OR_URL, (m) => {
      holes.push(m)
      return `\u0002${holes.length - 1}\u0002`
    })

    next = next.replace(ELLIPSIS_RE, (m) => {
      if (m === '……') return m
      changed += 1
      return '……'
    })
    next = next.replace(DASH_RE, (m) => {
      if (m === '——') return m
      changed += 1
      return '——'
    })

    if (quoteMode === 'curly') {
      next = next.replace(/「([^」\n]*)」/g, (_m, inner) => {
        changed += 1
        return `“${inner}”`
      })
      next = next.replace(/『([^』\n]*)』/g, (_m, inner) => {
        changed += 1
        return `‘${inner}’`
      })
    }

    next = next.replace(/\u0002(\d+)\u0002/g, (_m, i) => holes[Number(i)] ?? '')
    out.push(next)
  }

  return { text: out.join('\n'), changed }
}

/* ───────────────────────── 主引擎 ───────────────────────── */

/**
 * 去 AI 味。
 *
 * @param {string} text
 * @param {{ mode?: 'office'|'novel', strength?: 'light'|'normal'|'max',
 *           rules?: object, punct?: boolean, report?: boolean }} [opts]
 * @returns {{ text: string, stats: object }}
 */
export function applyDeslop(text, opts = {}) {
  const mode = RULES[opts.mode] ? opts.mode : 'office'
  const strength = RANK[opts.strength] !== undefined ? opts.strength : 'normal'
  const enabled = resolveRules(mode, opts.rules)
  const doPunct = opts.punct !== false
  const src = String(text ?? '')
  const report = opts.report !== false

  const before = report ? lintText(src, { mode, rules: enabled }) : null

  let outText = src
  const applied = { phrase: 0, clause: 0, sentence: 0 }

  if (strength !== 'light') {
    const lines = []
    let fence = false
    for (const raw of src.split('\n')) {
      if (FENCE_LINE.test(raw)) {
        fence = !fence
        lines.push(raw)
        continue
      }
      if (fence || isProtectedLine(raw)) {
        lines.push(raw)
        continue
      }
      let line = raw

      // 1. 整句删除 / 删分句（只有 normal 以上才会走到这里）
      for (const rule of RULES[mode]) {
        if (enabled[rule.id] === false) continue
        for (const fix of rule.fixes ?? []) {
          if (fix.kind !== 'sentence' && fix.kind !== 'clause') continue
          if (RANK[strength] < RANK[fix.min ?? 'normal']) continue
          if (fix.kind === 'clause') {
            const r = dropClauses(line, fix.re, { pureOnly: fix.pureOnly })
            if (r.count > 0) {
              applied.clause += r.count
              line = r.line
            }
            continue
          }
          const parts = splitSentences(line)
          const kept = []
          let dropped = 0
          for (const part of parts) {
            // 整句删的风险比删分句大得多，多一道长度闸：只有这一句短到装不下
            // 任何真事（fix.maxChars）才允许整句删。
            // 「这一夜，注定无人入眠」10 字 → 删；「命运的齿轮，从他出生那天起
            // 就咬得死死的」21 字 → 后面挂着真事，不动。
            const tooLong = fix.maxChars != null && visibleLen(part.body) > fix.maxChars
            if (!tooLong && visibleLen(part.body) > 0 && fix.re.test(part.body)) {
              dropped += 1
              continue
            }
            kept.push(part)
          }
          if (dropped > 0) {
            applied.sentence += dropped
            line = kept.map((p) => p.body + p.sep).join('')
          }
        }
      }

      // 2. 片段替换 / 删除
      for (const rule of RULES[mode]) {
        if (enabled[rule.id] === false) continue
        for (const fix of rule.fixes ?? []) {
          if (fix.kind !== 'phrase') continue
          if (RANK[strength] < RANK[fix.min ?? 'normal']) continue
          const r = rewrite(line, fix.re, fix.to ?? '', { skipQuoted: fix.skipQuoted, minClause: fix.minClause })
          if (r.count > 0) {
            applied.phrase += r.count
            line = r.line
          }
        }
      }

      lines.push(line)
    }
    outText = lines.join('\n')
    // 整段被删空会留下连续空行：压回一个空行，别留一堆空洞。
    outText = outText.replace(/\n{3,}/g, '\n\n').replace(/\n+$/, (m) => (m.length > 1 ? '\n' : m))
  }

  let punctChanged = 0
  if (doPunct) {
    const p = normalizePunct(outText, { quoteMode: mode === 'office' ? 'curly' : 'keep' })
    outText = p.text
    punctChanged = p.changed
  }

  const after = report ? lintText(outText, { mode, rules: enabled }) : null

  return {
    text: outText,
    stats: {
      mode,
      strength,
      rules: enabled,
      chars: visibleLen(outText),
      phraseFixes: applied.phrase,
      clauseFixes: applied.clause,
      sentenceFixes: applied.sentence,
      punctFixes: punctChanged,
      changed: outText !== src,
      before: before ? { aiScore: before.aiScore, findings: before.findings.length } : null,
      after: after ? { aiScore: after.aiScore, findings: after.findings.length } : null,
      aiScore: after ? after.aiScore : null,
      findings: after ? after.findings : [],
    },
  }
}
