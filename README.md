# dsh-wenfeng

在对话框里改文风，顺带管住工具调用。输入框左侧多一个「文风」按钮，点开是个二级菜单：

1. **工具调用开关**（默认「开」）。关掉之后，这个会话里**只剩一个工具**能用：
   「工具定义开启」（`wenfeng_tools_on`）。模型调用它，就把本会话的工具调用重新打开，
   其余工具一次性全部回来。开关工具只在关着的时候存在，打开之后它自己就消失了。
2. **去 AI 味优化器下拉**。两档：**办公文档**、**小说**。选了哪一档，就再展开一块
   参数调整器（写作参数 / 力度 / 标点 / 检查项 / 试一段）。

设置是**按会话**存的，写在插件目录的 `state.json`（可用 `DSH_WENFENG_STATE` 改路径）。

## 「关掉后只剩一个工具」是怎么做到的

`tools.restrict({ allow: [] })` 作用在 `view()` 的 **inherited 层**上
（`dsh-tools/lib/index.js:477-508`）：`admits()` 对空 allow 一律返回 false，
于是 global + 祖先层的工具统统从 `visible` 里消失，模型连声明都收不到，自然也调不动。

但 own 层是例外 —— `view()` 里 own 层的循环**不看 `admits`**，注册了就可见
（`:497-501`）。所以把开关工具注册在 agent 自己的 scope 上，它就正好是 restriction
唯一漏掉的那个：隐藏别的，留下自己。这不需要碰 executor，restriction 的 teardown
只是从 layer 上摘掉一条过滤器，不会留下空 record。

**失败兜底：先注册口子、后上 restriction。** 万一 `register()` 抛错（名字被占、
schema 不合法），就整段放弃、工具保持全开 —— 宁可工具全开着，也不能出现「全藏了
又没有任何办法打开」的死局。restriction 抛错时同样把口子撤掉。挂失败不记状态，
下一次 `tools/change` 会自动重试。

顺带一提：`wenfeng_deslop` 也是 own-scope 工具，绕开 restriction，所以关掉工具调用时
它干脆不注册 —— 否则「只想留一个口子」会变成「口子 + 去味工具」。

## 两条硬规则

**一、绝不改动工具定义。** 本插件只有两种状态：**全部工具、原样定义**，或者
**只剩一个口子**。不会去瘦身 / 改写 / 摘注解 / 压缩任何既有工具的 `description`
或 `parameters`。工具定义要么是原装的，要么这个工具压根不在。

曾经试过一版「影子注册」：在 own scope 注册同名工具，把描述压成一句、参数注解
摘掉，执行转发给原实现。实测能把 80 个工具的声明从 74.5 KB 压到 25.7 KB，但
它解决不了真正的问题（压声明并不阻止模型调用），而且瘦身逻辑一旦有 bug，模型
就会拿到残破的 schema —— 当时确实把名叫 `description` 的**参数**当成注解删了。
既然目标只是「别调工具」，就直接把工具收走。

**二、绝不用 `tools.setExecutor()`。** 早期 `mute-v1` 给 agent scope 塞了一个
`describe()` 返回空 schemas 的 executor，是唯一能连 own-scope 工具一起盖住的办法。
但 `setExecutor` 的 effect teardown 只做 `record.executor = void 0`，record 本身留在
`scoped` Map 里；`selectExecutor(scope)` 沿 scope 链找到**第一个**存在的 record 就停、
拿到 undefined 并不往父层找，而是直接抛 `ToolExecutorUnavailableError`。于是插件一
卸载 / 热重载，该会话每轮 `turn/start` 都在 `systemPrompt.assemble()` 里炸掉，彻底卡死。

## 参考了哪些工程

去 AI 味这件事已经有成规模的现成工程，本插件不另起一套，只把它们的结论做成
可执行的规则。**提示词的来源写在 `lib/prompt.js` 的文件头，引擎规则的来源写在
`lib/deslop.js` 的文件头**：

| 用在哪 | 参考工程 | 借了什么 |
| --- | --- | --- |
| 提示词 | [larashero3-dotcom/lieflat-less-ai-tone](https://github.com/larashero3-dotcom/lieflat-less-ai-tone) | 520 万字语料统计的 13 条规则与实测倍数（翻案腔 3.4×、提示语冒号 3.8×、顿号罗列、相邻句同构）；**X 级「永不改」清单**（序数词小标题、「这意味着」复述、漂亮词黑名单等经配对复测后方向反转的项）；六条改写原则（最小改动、信息守恒、**不制造参差**、结构不动、改完自查） |
| 提示词 | [qi531416/novel-humanize](https://github.com/qi531416/novel-humanize) | 人味技法库 30 条（糙话 / 走神闲笔 / 迟钝记错 / 碎对话 / 具体而不解释 / 情绪体感化 / 数字体感化 / 减空洞加颗粒）；节奏 8 铁律（长句后必接短句、同一节奏不超两段、段落长度必须变、不许连续三句同构）；L1–L4 自检；**误伤警告「看密度不看单次」** |
| 提示词 | [2384291629/novel-live-writing-two](https://github.com/2384291629/novel-live-writing-two) | L1 硬校验（对称排比清零、内心总结句清零、引号用「」、句号密度每百字 5-8）、朱雀 6 特征、翻案腔七种外衣的分类法 |
| 提示词 | [MrGeDiao/shuorenhua](https://github.com/MrGeDiao/shuorenhua) | 保守编辑授权模型：「保住什么」逐条（事实 / 谁做什么 / 数字对应什么 / 条件 / 范围 / 否定 / 情态 / 结算关系）、只允许五类改写动作、改完逐句对照核查 |
| 办公文档 | [larashero3-dotcom/lieflat-gongwen](https://github.com/larashero3-dotcom/lieflat-gongwen) | 102 万字公文语料统计：句长中位 53-56 字、顿号密度、60-72% 不用百分比、「必须/应当」0.56‰、依据式开头只占 6-8% |
| 办公文档 | [Liuxiangjian-ai/official-document-skill](https://github.com/Liuxiangjian-ai/official-document-skill) | V1.3 的 humanizer 二次审稿七查（意义膨胀 / 假深刻动词链 / 模糊主体 / 规则三连 / 同义词轮换 / 元话语 / 万能结论）、判断强度五级 |
| 小说 | [zenstory-ai/oh-story-claudecode](https://github.com/zenstory-ai/oh-story-claudecode) 的 `story-deslop` | 三层诊断（表达 / 用笔 / 故事）、分级禁词索引、竖屏节奏 20-27 字、身体反应删除测试、改稿权限（新增动机要先问作者） |
| 通用 | [ai-zixun/humanizer-zh](https://github.com/ai-zixun/humanizer-zh) | 八条核心规则里的翻译腔、空泛大词、机械结构、标点排版 |

`lieflat-gongwen` 是 PolyForm Noncommercial 许可，`lieflat-less-ai-tone` 未声明许可，
所以这里**只借它们的统计结论和改写原则、没有拷贝任何文本或代码**；`novel-humanize`、
`novel-live-writing-two` 未声明许可，同样只借说法不搬原文。规则本身（正则、阈值、
删除策略、提示词措辞）都是本仓库自己写的。

## 去 AI 味这一档做了什么

两半，分工是「**提示词管新写的，工具管已经写好的**」：

- **提示词**（主力）：`lib/prompt.js` 按档位 + 面板参数**现场组装**一节系统提示词
  （order 921）。办公文档一档讲真实公文长什么样、必须清掉的七种痕迹、判断强度怎么
  对上事实、收尾口气；小说一档讲三条铁律、开写前定三件事、节奏、活人感从哪来、
  十条硬禁令、误伤警告、改稿六步与改稿权限。**改参数会重新挂提示词**（`promptKey`
  里含参数的 JSON），所以面板上的每个选项都真的影响模型一开始怎么写。
- **确定性工具 `wenfeng_deslop`**：把已经写好的话过一遍机器能做的清理。

### 小说档只体检、不改写

这条是踩坑之后定下的。早先小说档也做自动改写，结果在正常中文上主动破坏句子：
「他不是别人，是他亲哥」被展开成「他他亲哥」（主语重复），「这意味着什么？」被删成
「什么？」，「他这一夜注定要失眠，但他不在乎」被删成「但他不在乎」（主语和事实一起
没了）。中文里这些句式对不对完全取决于上下文，正则判断不了。

所以现在：**小说档所有 `review` 项都只报不改**，清单照样点名、照样算 AI 味指数，
但一个字都不动，改不改交给读得懂上下文的模型。办公档保留自动清理，因为公文套话
（「凝心聚力」「走深走实」）的判断比小说句式可靠得多。

三档力度，语义是硬的：

| 力度 | 小说档 | 办公文档档 |
| --- | --- | --- |
| `light` 轻 | 一个字都不改，只出体检清单 | 同左 |
| `normal` 中 | 同上（小说档全程不改写） | 删引导语、推导句（「综上所述」「这意味着」「由此可见」），以及**整句都是口号**的分句 |
| `max` 强 | 同上，只是清单更严 | 再加公文里的万能结尾删掉那个分句 |

**「不是 A，而是 B」永远不改。** 引擎只在清单里点名，提示词那半边也写死了同一条
禁令（`lib/prompt.js` 的「〇、先记住三条铁律」第三条）。

公文套话在 `normal` 档就会动，但只删**纯口号分句**，三条边界都是实测踩出来的：

- 分句里除了口号还有实词 → 不动。「真抓实干，推动项目落地」删前一半就把事删没了；
- 分句在**句首**且剥完口号还剩东西 → 不动。「他真抓实干，把道路修好了」删掉首句
  剩一个「他」也是主语，删了就丢，
  所以句首那格要求剥完**一点都不剩**才删，「凝心聚力、真抓实干，全力推动项目建设」
  这种纯口号开头照样能删；
- 整句都是口号且删完一字不剩 → 保守放弃（`visibleLen < 4` 分支）。

删除只丢命中分句自己那个分隔符，前一个逗号留着 —— 否则「走深走实，提质增效，为……」
删中间那句会粘成「走深走实为……」，两个分句粘一起是病句。

设计上有一条硬约束：**机器猜错一次就毁原意，所以能不删就不删。**
整句删除只在两种情况下发生：一是原句**整个**就是那句套话，二是它的长度不超过
`maxChars`（14–20 字，逐条规则单独定）—— 句子一旦长了，后面必然挂着真事，
「命运的齿轮，从他出生那天起就咬得死死的」这种就不动。并且这几条正则都是
**整句锚定 + 白名单收尾词**，多一个字都不匹配：「这一夜注定不平凡，他杀了人」
对不上 `^这一[夜天刻][，,]?\s*注定\s*(?:无人入眠|难眠|失眠|不眠)$`，原样留着。

**永远不动的东西**：代码块、行内代码、URL、路径（`D:\work\a--b.md` 的 `--` 不会被改成
`——`）、表格、HTML 注释。小说档还把成对引号里的台词排除在「否定翻转 / 引号强调」
之外 —— 台词里「不是我不去，是我去不了」是正常口语。

体检清单里的每一项都是 `review`（该改）或 `advisory`（只是密集，未必该动），
带命中次数、密度、和最多三条样例。小说档 13 项、办公档 10 项。工具只报不改的项
（否定翻转、万能声线、公文推导链、抽象收束、对称排比、内心总结句、模糊主体、
微动作复读、模板比喻）是因为它们**需要看上下文**，改了容易编造事实或造出病句。

## 面板上的参数调整器

选了一档之后面板里会展开：

- **写的时候按这些来**（写作参数，直接进系统提示词）：
  - 小说：人称（第三人称限知 / 第一人称 / 第三人称全知）、类型（通用 / 悬疑 / 言情 /
    玄幻修仙 / 都市现实）、节奏（快 / 中 / 慢）、对话密度（少 / 中 / 多）、
    颗粒感（轻 / 中 / 重）、两个开关（允许糙话、允许玩梗）。
  - 办公：文种（通用 / 通知 / 请示 / 报告 / 总结 / 方案 / 讲话 / 调研）、
    口气（平实 / 稳健 / 正式）、篇幅（短 / 中 / 长）、
    序号写法（顿号式「一、」/「一是二是」/ 阿拉伯数字）。
- **力度**：三格分段器（轻 / 中 / 强），当前档一句话说明。
- **标点**：开关。打开就统一省略号 `……`、破折号 `——`，办公文档档顺带把「」换成 “”。
- **检查项**：两列网格，每一项可以单独关掉，带全选 / 全不选。加粗的是 `review` 项，
  hover 显示该项在查什么。**关掉的检查项不会再出现在提示词的「写完自查」清单里。**
- **试一段**：贴一段文字当场看效果，显示「AI 味指数 78 → 36」和改后正文。
  用的是 `/api/wenfeng/preview`，只预览，不改会话状态，也不消耗模型调用。

参数也是按会话存的，和档位一起写进 `state.json`。深合并，改一项不会把别的冲掉；
两档各有自己的参数桶，切档不会互相覆盖。

## 结构

```
package.json        dsh.bundle.patch + dsh.client（web）
cordis.patch.yml    bundle patch 层
lib/index.js        宿主半边：状态、按会话挂载、工具调用闸门、/api/wenfeng
lib/prompt.js       两档提示词：参数定义、缺省值规整、按参数现场组装（纯函数）
lib/deslop.js       去 AI 味引擎：规则表、体检、改写、标点规整（纯函数，无宿主依赖）
lib/client.js       浏览器半边：conversation.input.left 里的按钮 + body 上的浮层
locale/{zh,en}.json 面板标题/描述
icon.svg
test/gate.test.mjs  闸门行为回归测试（假 ctx 复刻 ToolsService 语义）
test/deslop.test.mjs 去 AI 味引擎 + 提示词 + HTTP 接口回归测试
tools/asar.mjs      从 app.asar 里抽源码用的读取器（调试辅助）
tools/zstd.mjs      解多帧 zstd 会话日志（调试辅助）
```

## 测试

```bash
node test/gate.test.mjs
node test/deslop.test.mjs
```

`gate.test.mjs` 12 组用例，对照真实 `ToolsService` 语义搭的假 ctx（`view()` 的
inherited/own 规则、`admits()`、`restrict()` 的校验、`register()` 触发 `tools/change`、
`selectExecutor` 空 record 抛错）。覆盖：

- 默认开着：工具全在、没有 restriction、没有 own 工具
- 关掉后**只看得见一个** `wenfeng_tools_on`，原来的工具连 `execute` 都调不到
- 调用口子 → 工具全部回来、restriction 撤掉、口子自己消失、状态写成「开」
- 连关两次不叠 restriction / 不叠口子
- 关着的时候装了新工具，新工具同样被同一条 `allow: []` 盖住（不需要重挂）
- 选档 + 关工具：提示词节在，但 `wenfeng_deslop` 不挂
- 选档 + 开工具：`wenfeng_deslop` 挂上且可执行
- **挂闸门失败（register 抛错）→ 工具保持全开**，修好后下一次 `tools/change` 能正常关上
- `record.dispose()`（插件被关 / 热重载）后工具全恢复，`selectExecutor` 不抛、拿到的仍是部署默认 executor
- 全程 `setExecutor` 调用次数为 0
- `/check` 在人为制造的坏 executor 状态下仍能正常回答
- UI 接口往返三轮开关，每次都干净

`deslop.test.mjs` 16 组用例，覆盖：受保护内容字节不变（含路径里的 `--`）、light 一个
字节不改但照样出清单、normal 只删引导语、max 删分句而不误删主干、台词保护、
规则开关的两种形状（扁平 / 分档）、元信息完整、标点规整、边界（空串 / 未知档位 /
第二遍不反弹）、HTTP 状态往返与深合并、preview 的三种用法、导出名稳定，
以及几组专门锁回归的：

- `#4b` 纯口号分句删除的四条边界（实词 / 句首 / 整句口号 / 单分句）和「分句不能粘一起」；
- `#4c` **反例回归**：17 条实测被旧版改坏的句子必须一字不动（「他不是别人，是他亲哥」
  「不是怕她，是怕她真的会动手」「这意味着什么？」「他这一夜注定要失眠，但他不在乎」
  「命运的齿轮，从他出生那天起就咬得死死的」「这一夜，注定无人入眠。」……），
  同时断言这些项**仍然出现在清单里** —— 守卫不能变成把功能关掉；
- 长度闸：同一条规则对「这一夜，注定无人入眠。」（删）和「这一夜注定不平凡，他杀了人。」
  （留）必须给出不同结果；
- `#13` 提示词组装：两档都非空、没有残留 `{{`、每个检查项都出现在提示词里、
  改参数（人称 / 类型 / 文种 / 篇幅）必须真的改变提示词、关掉的检查项不能出现在
  「写完自查」那一段（只看那一段，因为正文本来就会提到这些毛病名）；
- `#13b` 参数深合并：两档参数桶互不覆盖、非法值退回缺省、未知键丢弃。

## 接口

- `GET /api/wenfeng/state?session=<id>` →
  `{ ok, rev, tools, tone, deslop:{strength,punct,rules,params}, tones[], strengths[], rules[], params[] }`
  （`rules` 是当前档位的检查项清单，`params` 是当前档位的写作参数定义，
  两者都只在选了档位时非空）
- `POST /api/wenfeng/state` `{ session, tools?, tone?, deslop? }` →
  更新并立刻对活着的 agent 生效，返回结构和 GET 一致。`deslop` 深合并，可以只给
  `{strength:'max'}`、`{rules:{office:{percent:false}}}` 或
  `{params:{novel:{pov:'first'}}}`
- `GET /api/wenfeng/check?session=<id>` → `{ ok, rev, session, state, gate, toolCount, tools, error }`
  （诊断用，走 `tools.definitions()`，不碰 executor；`gate: true` 表示工具关着且口子挂上了，
  此时 `tools` 应该恰好是 `["wenfeng_tools_on"]`）
- `POST /api/wenfeng/preview`
  `{ text, session?, mode?, strength?, punct?, rules?, lintOnly?, punctOnly? }` →
  `{ ok, mode, strength, text, stats, original }`；`lintOnly` 只回清单，`punctOnly` 只规整标点

四个接口都带 `rev`，值是 `lib/index.js` 里 `REV` 常量的副本。改完插件查一下 `rev` 有没有变，
是判断「宿主到底加载的是新代码还是旧代码」最快的手段 —— 没变就说明宿主没重载。
