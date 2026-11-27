/**
 * 提示词组装：把「档位 + 参数 + 体检项」拼成一节系统提示词。
 *
 * 为什么单独一个文件：去 AI 味真正靠的是这段文字（让模型一开始就别那么写），
 * 正则只能做机械清理和体检。这两件事的代码分开，改提示词不会顺手碰到引擎。
 *
 * 参数表的结构参考了几个开源工程的做法：
 *   - 参数只影响「怎么写」，不影响「写什么」。事实、数字、人名一律以用户给的为准。
 *   - 每个参数项带一段可以直接进提示词的正文（text），不在这里拼条件分支，
 *     免得以后加参数要改一堆 if。
 *   - 检查项（lint rules）也进提示词：关掉的项不再要求模型自查。
 *
 * 参考来源：
 *   - qi531416/novel-humanize 的 techniques.md / checklist.md（30 条技法、L1-L4 自检、
 *     节奏 8 铁律、误伤警告表、「看密度不看单次」）
 *   - 2384291629/novel-live-writing-two（L1 硬校验、朱雀 6 特征、翻案腔禁令）
 *   - larashero3-dotcom/lieflat-less-ai-tone（13 条带实测倍数的规则、X 级「永不改」清单、
 *     信息守恒 / 不制造参差 / 最小改动三条改写原则）
 *   - MrGeDiao/shuorenhua（保守的编辑授权模型：只允许五类动作、保住什么）
 *   - larashero3-dotcom/lieflat-gongwen（公文 102 万字语料统计）
 *   - Liuxiangjian-ai/official-document-skill V1.3（humanizer 七查、判断强度五级）
 */

/* ───────────────────────── 参数表 ───────────────────────── */

/**
 * 每个参数项：
 *   id      存进 state 的键
 *   type    'seg'（分段选择）| 'switch'（开关）
 *   text    该取值要粘进提示词的那句话；switch 用 onText
 *   default 缺省取值
 *
 * 注意：text 里不要写「用户」，提示词是对模型说话。
 */
const NOVEL_PARAMS = [
  {
    id: 'pov',
    label: '叙述视角',
    labelEn: 'POV',
    hint: '只写视角人物知道的事，是「不像 AI」成本最低的一招',
    hintEn: 'Only what the POV character knows',
    type: 'seg',
    default: 'third-close',
    options: [
      {
        value: 'third-close',
        label: '三人称贴身',
        labelEn: '3rd close',
        text: '叙述走第三人称贴身视角：只写他能看见、听见、想到的，别人的心理不进去。',
      },
      {
        value: 'first',
        label: '第一人称',
        labelEn: '1st person',
        text: '叙述走第一人称：只写「我」知道的事，不写「我」看不见的东西，不用全知口吻补旁白。',
      },
      {
        value: 'third-omni',
        label: '三人称全知',
        labelEn: '3rd omni',
        text: '叙述走第三人称全知，可以切到别人身上；但不要借全知口吻替读者总结意义，那是解说员。',
      },
    ],
  },
  {
    id: 'genre',
    label: '题材',
    labelEn: 'Genre',
    hint: '换题材会换掉这一档强调的技法',
    hintEn: 'Switches the technique emphasis',
    type: 'seg',
    default: 'general',
    options: [
      { value: 'general', label: '通用', labelEn: 'General', text: '' },
      {
        value: 'mystery',
        label: '悬疑',
        labelEn: 'Mystery',
        text: '悬疑的规矩：关键信息打散成五到七片藏在日常细节里，不许坐下来一口气讲清；至少一处主角推理出错；留一个「写来干嘛」的闲笔，最后才有用。',
      },
      {
        value: 'romance',
        label: '言情',
        labelEn: 'Romance',
        text: '言情的规矩：情绪靠动作和沉默推进，不靠内心独白反复确认心意；每次靠近都要有具体阻力和代价，不要一路顺水。',
      },
      {
        value: 'xuanhuan',
        label: '玄幻修仙',
        labelEn: 'Xianxia',
        text: '玄幻修仙的规矩：力量体系写清代价和上限，别只写效果；打斗写判断和选择，不堆形容词；金手指爽点、越级反杀是题材约定，不要按现实主义判假。',
      },
      {
        value: 'urban',
        label: '都市现实',
        labelEn: 'Urban',
        text: '都市现实的规矩：职业细节要经得起同行瞟一眼；冲突来自具体利益和关系，不来自巧合。',
      },
    ],
  },
  {
    id: 'pace',
    label: '句子节奏',
    labelEn: 'Pace',
    hint: '节奏雷同是朱雀这类检测最认的一条',
    hintEn: 'Uniform rhythm is the strongest tell',
    type: 'seg',
    default: 'even',
    options: [
      {
        value: 'brisk',
        label: '短促',
        labelEn: 'Brisk',
        text: '全篇以短句为主：一句一段，动作和对白推进，叙述段落不超过三句。',
      },
      {
        value: 'even',
        label: '均衡',
        labelEn: 'Even',
        text: '长短句交替：动作和对白用短句，心理和交代用长句，长句后面必须接一句短的。',
      },
      {
        value: 'slow',
        label: '舒缓',
        labelEn: 'Slow',
        text: '以中长句为主，允许铺陈；但每段必须有一处短句或断句把节奏打散。',
      },
    ],
  },
  {
    id: 'dialogue',
    label: '对话密度',
    labelEn: 'Dialogue',
    hint: '场景章带引号的直接对话低于两成，读起来就像旁白说明',
    hintEn: 'Under 20% direct speech reads like narration',
    type: 'seg',
    default: 'mid',
    options: [
      {
        value: 'low',
        label: '低',
        labelEn: 'Low',
        text: '对话占场景篇幅两成左右，其余用动作和细节承载。',
      },
      {
        value: 'mid',
        label: '中',
        labelEn: 'Mid',
        text: '对话占场景篇幅三到四成，是主要推进手段；对白要碎片化，不要轮流发言。',
      },
      {
        value: 'high',
        label: '高',
        labelEn: 'High',
        text: '对话占场景篇幅四成以上，用对白打完这场戏，叙述只做必要交代。',
      },
    ],
  },
  {
    id: 'grit',
    label: '细节颗粒',
    labelEn: 'Grit',
    hint: '减空洞、加颗粒；只减不加会干巴，只加不减会臃肿',
    hintEn: 'Cut generic, add specific',
    type: 'seg',
    default: 'normal',
    options: [
      {
        value: 'light',
        label: '克制',
        labelEn: 'Light',
        text: '私人细节点到即止，一篇两三处即可，不堆生活流。',
      },
      {
        value: 'normal',
        label: '标准',
        labelEn: 'Normal',
        text: '私人细节要具体到「只有这个人才会这样」：他用的东西、他的习惯动作、他记错的年份。',
      },
      {
        value: 'heavy',
        label: '浓',
        labelEn: 'Heavy',
        text: '细节写足：气味、触感、重复的小动作、身体的不体面（憋尿、口臭、旧伤）。宁可脏一点，不要干净得像样板间。',
      },
    ],
  },
  {
    id: 'slang',
    label: '允许糙话',
    labelEn: 'Rough talk',
    hint: '按身份和场合来，不是每句都糙',
    hintEn: 'By character and situation',
    type: 'switch',
    default: true,
    onText: '允许角色说糙话、脏话——按身份和场合，不是每句都糙。',
  },
  {
    id: 'humor',
    label: '允许玩梗',
    labelEn: 'Humor',
    hint: '人物不能 OOC，悲剧高潮不玩',
    hintEn: 'Never out of character',
    type: 'switch',
    default: true,
    onText: '允许适度玩梗和吐槽；但人物不能 OOC，悲剧高潮不玩。',
  },
]

const OFFICE_PARAMS = [
  {
    id: 'docType',
    label: '文种',
    labelEn: 'Document type',
    hint: '选对了文种，结构才不用套模板',
    hintEn: 'Pick the genre first',
    type: 'seg',
    default: 'general',
    options: [
      { value: 'general', label: '通用', labelEn: 'General', text: '' },
      {
        value: 'notice',
        label: '通知',
        labelEn: 'Notice',
        text: '通知：正文开头直接写依据和事项，结尾写执行要求与时限；不写感想，不写意义。',
      },
      {
        value: 'request',
        label: '请示',
        labelEn: 'Request',
        text: '请示：一文一事，写清缘由、事项、请批意见，结尾「妥否，请批示。」；不要在同一份里夹带多件事。',
      },
      {
        value: 'report',
        label: '报告',
        labelEn: 'Report',
        text: '报告：先结论后过程，写清做了什么、结果如何、还剩什么问题；不写口号式总结。',
      },
      {
        value: 'summary',
        label: '工作总结',
        labelEn: 'Yearly summary',
        text: '工作总结：按工作板块分块，每块写「做了什么—怎么做的—结果如何」；数字能落地的落地，落不了写【待补：xx】。',
      },
      {
        value: 'plan',
        label: '工作方案',
        labelEn: 'Work plan',
        text: '工作方案：写清目标、任务分工、时间节点、保障措施；每项任务要落到单位和时限，不写「进一步加强」这种空转。',
      },
      {
        value: 'speech',
        label: '讲话稿',
        labelEn: 'Speech',
        text: '讲话稿：按「肯定成绩—指出问题—提出要求」走，多用短句和要求词，少用书面复句；一段只说一件事。',
      },
      {
        value: 'research',
        label: '调研报告',
        labelEn: 'Field report',
        text: '调研报告：先摆情况和数据，再分析原因，最后提建议；建议要能落到「谁、什么时候、做什么」。',
      },
    ],
  },
  {
    id: 'voice',
    label: '语气强度',
    labelEn: 'Tone',
    hint: '判断只能到事实撑得住的那一步',
    hintEn: 'Only as strong as the facts',
    type: 'seg',
    default: 'steady',
    options: [
      {
        value: 'plain',
        label: '平实',
        labelEn: 'Plain',
        text: '语气平实：多用动词，少用形容词；判断只说到事实能支撑的那一步。',
      },
      {
        value: 'steady',
        label: '稳健',
        labelEn: 'Steady',
        text: '语气稳健：可以用「扎实推进」「有序开展」这类常用语，但一段里最多一个，其余写具体动作。',
      },
      {
        value: 'formal',
        label: '正式',
        labelEn: 'Formal',
        text: '语气正式：严格用公文常用表述和称谓，不用口语词，不用网络语。',
      },
    ],
  },
  {
    id: 'len',
    label: '篇幅',
    labelEn: 'Length',
    hint: '篇幅决定了要不要分块、分几块',
    hintEn: 'Drives the structure',
    type: 'seg',
    default: 'mid',
    options: [
      {
        value: 'short',
        label: '短',
        labelEn: 'Short',
        text: '篇幅控制在一千字以内：只留最必要的背景，主体直接进事项。',
      },
      {
        value: 'mid',
        label: '中',
        labelEn: 'Mid',
        text: '篇幅两千到三千五百字：背景一段，主体分三到五块，结尾落到下一步。',
      },
      {
        value: 'long',
        label: '长',
        labelEn: 'Long',
        text: '篇幅四千字以上：可以分多层标题，但每层标题下必须有具体内容，不许只剩一句总括。',
      },
    ],
  },
  {
    id: 'numbering',
    label: '层级编号',
    labelEn: 'Numbering',
    hint: '层级越少越像真公文',
    hintEn: 'Fewer levels reads more real',
    type: 'seg',
    default: 'dun',
    options: [
      {
        value: 'dun',
        label: '一、（一）',
        labelEn: 'Chinese',
        text: '层级用「一、」「（一）」「1.」，最多三层。',
      },
      {
        value: 'yishi',
        label: '一是二是',
        labelEn: 'Yishi',
        text: '并列事项用「一是……二是……三是……」，但只在确实并列时用，几件事写几件。',
      },
      {
        value: 'numeric',
        label: '1. 1.1',
        labelEn: 'Numeric',
        text: '层级用「1.」「1.1」「1.1.1」这种数字编号（工作方案、技术类文档常用）。',
      },
    ],
  },
]

export const PROMPT_PARAMS = { office: OFFICE_PARAMS, novel: NOVEL_PARAMS }

/** 给 UI 用的参数表（不含 text 正文）。 */
export function paramMeta(mode) {
  return (PROMPT_PARAMS[mode] ?? []).map((p) => ({
    id: p.id,
    label: p.label,
    labelEn: p.labelEn,
    hint: p.hint,
    hintEn: p.hintEn,
    type: p.type,
    default: p.default,
    options: (p.options ?? []).map((o) => ({
      value: o.value,
      label: o.label,
      labelEn: o.labelEn,
    })),
  }))
}

/** 缺省参数（只留该档认识的键）。 */
export function defaultParams(mode) {
  const out = {}
  for (const p of PROMPT_PARAMS[mode] ?? []) out[p.id] = p.default
  return out
}

/**
 * 只认参数表里已知的键和取值；形状不对的一律退回缺省。
 * 这样面板多传一个键、旧 state.json 少一个键，都不会把提示词拼坏。
 */
export function normalizeParams(mode, raw) {
  const out = defaultParams(mode)
  if (!raw || typeof raw !== 'object') return out
  for (const p of PROMPT_PARAMS[mode] ?? []) {
    const v = raw[p.id]
    if (p.type === 'switch') {
      if (typeof v === 'boolean') out[p.id] = v
      continue
    }
    if (typeof v === 'string' && (p.options ?? []).some((o) => o.value === v)) out[p.id] = v
  }
  return out
}

/* ───────────────────────── 各档的正文 ───────────────────────── */

/**
 * 模板里的 {{name}} 会被替换成参数正文。留空表示该参数不额外说话。
 * 提示词里的统计数字都来自参考工程的语料统计，保留数字是因为它比形容词有用：
 * 「句长中位 53-56 字」是可以照着写的，而「写得自然点」不是。
 */
const OFFICE_BODY = `## 写办公文档（文风插件 · 去 AI 味）

这一节只管**怎么写**，不管写什么。事实、数字、单位名、时间一律以用户给的为准；
没给的写【待补：xx】占位，绝不编。

### 一、真实公文长什么样（102 万字语料统计）
- 平均句长 53-56 字，长句接近一半。**公文最强的语言指纹不是排比，是「A、B、C、D」并列枚举**，顿号密度是自媒体的四到五倍。
- 「必须 / 应当」密度只有 0.56-0.58‰：一篇 3000 字里出现一两次，不是每段都有。
- 依据式开头（「根据……要求」）只占 6-8%；75-87% 自然收束，「请遵照执行」类不到 2%。
- 60-72% 的公文**完全不用百分比**（经验总结 100%、工作方案 80%、调研报告 51%）。
- 分析类小标题平均 17 字、自己承载观点；业务类小标题 4-8 字。

### 二、这一份的写法
{{docType}}
{{len}}
{{numbering}}
{{voice}}

### 三、必须清掉的七种痕迹
1. **意义膨胀**：重要里程碑、重大而深远、充分彰显、历史性突破 → 写清这件事具体改变了什么、谁受益。
2. **假深刻动词链**：推动、促进、助力、彰显、赋能、夯实、筑牢连发 → 一句里最多留一个，其余换成具体动作和对象。
3. **模糊主体**：相关部门、有关方面、有关单位 → 写出具体单位；用户没给就问，或者写【待补：责任单位】。
4. **规则三连**：硬凑「一是 / 二是 / 三是」→ 有几件事写几件。
5. **同义词轮换**：同一个东西换三种说法（工作 / 任务 / 事项）→ 全文叫一个名字。
6. **元话语**：下面从三个方面展开、综上所述、由此可见 → 直接说事。
7. **万能结论**：谱写新篇章、提供坚强保障、注入强劲动力、奠定坚实基础 → 落到下一步具体任务、报送节点、完成时限。

### 四、判断强度只对得上事实
事情做到哪一步就说哪一步：已启动正在开展 → 有序推进 → 取得进展初见成效 → 取得明显成效形成机制 → 重大突破历史性成就。**没有证据不许往上跳一级。**

### 五、收尾与口气
- 不要默认收在口号上。可以收在：下一步做什么、什么时间报什么、还剩什么问题。多数公文就是这么收的。
- 少用「我们坚信」「必将」，用「将」「计划」「拟」。
- 不写「在当今时代」「随着……的不断发展」这种开头，直接进事。
- 中英文之间加半角空格；术语保持官方写法（LLM 不写成「大模型 llm」）；日期写「2026 年 2 月 26 日」。
- 用户明确说要通知 / 请示 / 批复这类法定文书时，格式照规定办；本节只管语言。`

const NOVEL_BODY = `## 写小说（文风插件 · 去 AI 味）

核心一句：**先别让 AI 腔进稿子，再谈改稿。**
保留竖屏节奏、直给情绪、留住爽虐张力；不追求严肃文学，也不为「文学性」把短段合成书面长句。

### 〇、三条铁律（违反任何一条都比不改更糟）
1. **能说出这句为什么假，才动手改。** 说不出具体理由（「读着像 AI」不算理由）就原样留着。
   宁可留下三句可疑的，不要改坏一句好的。
2. **不编。** 不新增原文没有的动作、对话、反应、心理、围观者、数据。
   「展开」只指把原文已经写了但一笔带过的东西写清楚，不是自己造一段戏。
3. **「不是 A，而是 B」是正常中文修辞，不是 AI 腔。**
   机械展开成 B 会出「他他亲哥」这种病句，也会把「不是怕她，是怕她真的会动手」改成丢了主语的
   「怕她真的会动手」。只有整句就是在空转（没有主语、没有具体所指）时才精简。

改完回读一遍：**每一句都能指出对应原文的哪一句**。指不出来的，就是你自己编的，删掉。

### 一、开写前先定三件事
1. 这场戏要让读者体验到什么（打脸 / 反制 / 升温 / 立钩 / 破局 / 关系翻转）。篇幅就往那儿放。
2. {{pov}}
3. 每个出场角色的嗓音：他怎么说话（长短、粗雅、爱不爱接话）。同一场里不许所有人一个腔。
{{genre}}

### 二、节奏（检测器最认这一条）
{{pace}}
- 长句（30-50 字）后面必须接短句（3-10 字），反之亦然；**同一节奏不许持续超过两段**。
- 段落长度必须变：200 字 → 15 字 → 80 字是正常形态。偶尔一句话独立成段。
- 不许连续三句以上长度或结构相近；随手抽五句连读，如果全是「主+谓+宾」一个模式，就是不合格。
- 碎句和停顿是人的指纹（「算了，这个先不说。」）。一篇里至少一处 2-5 字的极短判断。
- 情绪要跟句子同步：平静用逗号罗列，紧张愤怒把逗号换成句号，崩溃时句子可以碎。
- 检验方法只有一条：读出声。像和尚念经就不对。
- 句号密度参考每百字 5-8 个。碎句堆砌和长句连排，都是 AI 节奏。

### 三、活人感从哪来（不是靠加微动作和粗话）
- **具体，不解释。** 只写发生了什么，不替读者总结含义。「他很后悔」改成写他做了什么。
- **不许情绪贴标签**：「他很 X」「她感到 Y」「他意识到……」。改成身体、动作、反应。
- **私人细节**：细节要「只有这个人才会有」。监控、U 盘、旧相册、手机、钥匙这类通用道具，一篇里出现两个以上就要换。
{{grit}}
{{dialogue}}
- **对话碎片化**：一人说三个字，另一人不接话，第三人半句被打断。不要轮流发言，不要每句都带「他说道」。
- **不完美**：角色会猜错、会怂、会记错、会走神。「他当时没多想，过了两天才回过味来」比全知视角真。
- **灰度**：不要 100% 纯良或 100% 纯恶，至少两个角色有和立场矛盾的行为。
- **数字体感化**：「23 秒」「47 秒」「30 公分」这种精确数字是 AI 味，改「抽两根烟的工夫」「一步远」。
- **道具非功能化**：留一两个没用的东西（桌角那把生锈的钥匙），世界才不像为情节搭的。
- **减空洞加颗粒**：减掉任何小说都能套的通用修辞，加上只有这个人物这个场景才有的颗粒。只减不加会干巴，只加不减会臃肿。
{{extras}}

### 四、硬禁令（「一眼 AI」的最高权重特征）
1. **对称、排比、对仗、顶真**：读着顺口、工整、像格言的，一律打散。这是最高命中标记。
2. **内心总结句**：「他知道……」「他看出……」「他意识到……是……」——删掉，改成他不吭声、
   眼睛往哪儿扫、手在干什么。
3. **万能声线**：「声音不大，却不容置疑」「平静得像在宣判」「带着一丝不易察觉」——
   删的是那个态度标签，台词和动作本身留着。
4. **空转的否定翻转**：「没有 X，没有 Y，只有 Z」。有主语、有具体所指的「不是 A，而是 B」不在此列。
5. **公文推导链**：「这意味着」「由此可见」「真正重要的是」——删的时候必须留住后面的实义分句。
   「这意味着他必须往前走」→「他必须往前走」是对的；「这意味着什么？」删完只剩「什么？」，**这种不许删**。
6. **抽象收束**：「命运的齿轮开始转动」「这一夜注定无人入眠」「才刚刚开始」——
   只有整句都是这个的时候才整句拿掉；「所有人都震惊了，命运的齿轮开始转动」只去掉后半句。
7. **模板比喻**：「如潮水般涌来」「仿佛整个世界失去了颜色」。开篇天气和景物比喻尤其别写。
   换不出更好的就留着，换个近义词更糟。
8. **解释式冒号**：「他唯一确定的是：」——打散成句子。
9. **镜头式开头**：竖领子、拍尘土、深吸一口气、抬头看天、眯眼望远方——
   直接从人物当下状态、一句对话或一句碎念进。
10. **引号**：对白用「」，不要半角 ""。

### 五、误伤警告（这些不是 AI 味，改坏了更糟）
- 「不是 A，而是 B」低密度是正常修辞，鲁迅、李敖、罗翔都用。**800 字内三次以上才处理**。
- 短句独立成段：只有「每段都这样」才是病。
- 自然嵌入的小比喻：留着。
- 段段金句收束：连续三段才处理，只留一两段。
- 「然而 / 因此 / 此外 / 显然」这类连接词：段首都高频才删一半，不是见一个删一个。
- 单用的「微微 / 淡淡 / 缓缓 / 一丝 / 深吸一口气 / 脸色一变 / 瞳孔一缩」：合法。连刷扎堆才改。
- 一条总原则：**先看密度，再看语境。人类偶用是修辞，AI 是高频复用。**

### 六、改稿（用户给了现成稿才走这里，顺序不能反）
1. **先读通、锁上下文**：谁在哪儿、上一场发生了什么、埋了什么。
2. **诊断**：按「表达 / 用笔 / 故事」三层，说清哪一句、哪一段有问题，不要泛泛而谈。
3. **定档**：轻（只去泛化）/ 中（去泛化 + 去书面化）/ 重（重点段落重写）。
4. **一句一句改**：不顺手润色，不改变事实、数字、人物行为、因果。每个实词都要能在原文指出出处。
5. **硬清零**：上面第四节逐条过一遍。
6. **自检**：读出声；随抽五句看结构是否同款；每句能否指出原文对应句。

可以做的：修表达、删复述、恢复已有前情、把已写但含糊的地方写清楚。
**必须先问作者**：新增动机、证据、身份、能力或事件；改变决定、胜负、关系走向、揭露时机、结局。
短篇高频引擎（偷听撞破、反派自爆、围观打脸、快速决裂）和长篇金手指爽点是题材约定，
不要按现实主义或办案标准判假。

**规则清不掉活人感。该重写段落就重写，不要在词表上打转。**`

const BODY = { office: OFFICE_BODY, novel: NOVEL_BODY }

/* ───────────────────────── 组装 ───────────────────────── */

const STRENGTH_NOTE = {
  light: '**这次的力度是「轻」**：只在写作时避开上面那些痕迹，不要改动用户已经写好的句子。',
  normal: '**这次的力度是「中」**：可以删掉明显的空话和复述，句子骨架和事实不动。',
  max: '**这次的力度是「强」**：允许拆句、合句、重写整段；事实、数字、人物行为一律不动。',
}

function fill(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    const v = values[key]
    return typeof v === 'string' ? v : ''
  })
}

/**
 * 把模板里没被参数占住的空行压掉：某个参数选了「通用」时不留一排空行。
 */
function tidy(text) {
  return text
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+$/gm, '')
    .trim()
}

/**
 * 拼出这一档的系统提示词。
 *
 * settings   面板里选的参数（已经过 normalizeParams）
 * strength   light / normal / max
 * rules      这一档当前开着的检查项 id 数组；关掉的项不再要求模型自查
 * ruleLabels 对应 id 的中文名（用来在提示词里点名）
 */
export function buildPrompt(mode, settings, { strength = 'normal', rules = [], ruleLabels = [], skill = null } = {}) {
  const body = BODY[mode]
  if (!body) return ''
  const params = normalizeParams(mode, settings)
  const values = {}

  for (const p of PROMPT_PARAMS[mode] ?? []) {
    const v = params[p.id]
    if (p.type === 'switch') {
      values[p.id] = v ? p.onText : ''
      continue
    }
    const opt = (p.options ?? []).find((o) => o.value === v)
    values[p.id] = opt?.text ?? ''
  }
  // 「通用」题材 / 通用文种不留句子，顺便不留空行
  values.extras = (PROMPT_PARAMS[mode] ?? [])
    .filter((p) => p.type === 'switch' && params[p.id])
    .map((p) => `- ${p.onText}`)
    .join('\n')

  let text = tidy(fill(body, values))

  const strengthNote = STRENGTH_NOTE[strength]
  if (strengthNote) text += `\n\n${strengthNote}`

  if (rules.length > 0) {
    const names = rules.map((id) => {
      const i = ruleLabels.findIndex((r) => r.id === id)
      return i >= 0 ? ruleLabels[i].label : id
    })
    text += `\n\n### 写完自查这几项\n${names.map((n) => `- ${n}`).join('\n')}`
  }

  // 系统提示词是常驻摘要，技能是按需加载的深度手册。这里只负责「告诉模型手册
  // 在哪」——正文一个字都不往这里抄，否则上下文每轮都多几千字。
  if (skill && skill.name) {
    const when = skill.whenToUse ? `\n什么时候加载：${skill.whenToUse}` : ''
    text += `\n\n### 深度手册
这一节只是摘要。真要写长稿、改整篇，或者被说「一眼 AI」，先调 \`skill\` 工具加载 \`${skill.name}\`——里面有分层的判断标准、对照表和自检清单。不要凭这一节的印象动手。${when}`
  }

  text += `\n\n### 交给工具
写完可以调 \`wenfeng_deslop\` 过一遍。它做两件事：能百分百确定安全的机械清理，以及出一份体检清单。${
    mode === 'novel'
      ? '小说档**只体检不改写**——清单上的项要自己读上下文决定，多数情况下正确答案是不改。'
      : '办公文档档会删掉引导语、推导句和纯口号分句，剩下的痕迹要自己改写。'
  }
清单里剩下的（模糊主体、意义膨胀、万能结论）只能自己改写，工具不会替你编事实。`

  return text
}
