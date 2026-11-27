# dsh-wenfeng

在对话框里改文风，顺带管住工具调用。输入框左侧多一个「文风」按钮，点开是个二级菜单：

1. **工具调用开关**（默认「开」）。关掉之后，这个会话里**只剩一个工具**能用：
   「工具定义开启」（`wenfeng_tools_on`）。模型调用它，就把本会话的工具调用重新打开，
   其余工具一次性全部回来。开关工具只在关着的时候存在，打开之后它自己就消失了。
2. **去 AI 味优化器下拉**。两档：**办公文档**、**小说**。选了哪一档，就再展开一块
   参数调整器（力度 / 标点 / 检查项 / 试一段）。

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
可执行的规则。来源写在 `lib/deslop.js` 的文件头：

| 用在哪 | 参考工程 | 借了什么 |
| --- | --- | --- |
| 办公文档 | [larashero3-dotcom/lieflat-gongwen](https://github.com/larashero3-dotcom/lieflat-gongwen) | 102 万字公文语料统计：句长中位 53-56 字、顿号密度、60-72% 不用百分比、「必须/应当」0.56‰、依据式开头只占 6-8% |
| 办公文档 | [Liuxiangjian-ai/official-document-skill](https://github.com/Liuxiangjian-ai/official-document-skill) | V1.3 的 humanizer 二次审稿七查（意义膨胀 / 假深刻动词链 / 模糊主体 / 规则三连 / 同义词轮换 / 元话语 / 万能结论）、判断强度五级 |
| 小说 | [zenstory-ai/oh-story-claudecode](https://github.com/zenstory-ai/oh-story-claudecode) 的 `story-deslop` | 三层诊断（表达 / 用笔 / 故事）、分级禁词索引、竖屏节奏 20-27 字、身体反应删除测试、改稿权限（新增动机要先问作者） |
| 通用 | [ai-zixun/humanizer-zh](https://github.com/ai-zixun/humanizer-zh) | 八条核心规则里的翻译腔、空泛大词、机械结构、标点排版 |

`lieflat-gongwen` 是 PolyForm Noncommercial 许可，所以这里**只借统计结论、没有拷贝它的
任何文本或代码**；其余三个是 MIT。规则本身（正则、阈值、删除策略）都是本仓库自己写的。

## 去 AI 味这一档做了什么

两半，分工是「提示词管新写的，工具管已经写好的」：

- **提示词**：在系统提示词里挂一节（order 921），把上表的结论写成「怎么写」的规矩。
  办公文档一档讲真实公文长什么样、必须清掉的七种痕迹、判断强度怎么对上事实、收尾；
  小说一档讲表达层（竖屏节奏、身体反应删除测试）、用笔层（篇幅落在爽点）、故事层
  改稿权限（哪些能直接改、哪些必须先问作者）。
- **确定性工具 `wenfeng_deslop`**：把已经写好的话过一遍机器能做的清理。

三档力度，语义是硬的：

| 力度 | 做什么 |
| --- | --- |
| `light` 轻 | **一个字都不改**，只出体检清单。适合原文不敢动、先看看哪里像 AI |
| `normal` 中 | 只删机器能安全判断的：引导语、推导句（「综上所述」「这意味着」「由此可见」），以及**整句都是口号**的分句。句式不动 |
| `max` 强 | 再加两件：整句都是万能套话的（「这一夜，注定无人入眠。」）整句删；公文里的万能结尾删掉那个分句 |

**「不是 A，而是 B」永远不改。** 这条是踩过的坑：早先版本把它机械展开成 B，
「他不是别人，是他亲哥」变成「他他亲哥」（主语重复），「不是怕她，是怕她真的会动手」
变成「怕她真的会动手」（丢掉主体，意思变了）。中文这个句式的对错完全取决于上下文，
正则判断不了，所以引擎只在清单里点名，改不改交给模型读上下文决定。提示词那半边
也写死了同一条禁令（`lib/index.js` 的 novel 提示词「〇、先记住三条铁律」）。

公文套话（「凝心聚力」「真抓实干」「走深走实」「提质增效」这类）在 `normal` 档就会动，
但只删**纯口号分句**，三条边界都是实测踩出来的：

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
带命中次数、密度、和最多三条样例。工具只报不改的项（模糊主体、意义膨胀、
微动作复读、模板比喻）是因为它们**需要看上下文**，改了容易编造事实。

## 面板上的参数调整器

选了一档之后面板里会展开：

- **力度**：三格分段器（轻 / 中 / 强），当前档一句话说明。
- **标点**：开关。打开就统一省略号 `……`、破折号 `——`，办公文档档顺带把「」换成 “”。
- **检查项**：两列网格，每一项可以单独关掉，带全选 / 全不选。加粗的是 `review` 项，
  hover 显示该项在查什么。
- **试一段**：贴一段文字当场看效果，显示「AI 味指数 78 → 36」和改后正文。
  用的是 `/api/wenfeng/preview`，只预览，不改会话状态，也不消耗模型调用。

参数也是按会话存的，和档位一起写进 `state.json`。深合并，改一项不会把别的冲掉。

## 结构

```
package.json        dsh.bundle.patch + dsh.client（web）
cordis.patch.yml    bundle patch 层
lib/index.js        宿主半边：状态、按会话挂载、工具调用闸门、两档提示词、/api/wenfeng
lib/deslop.js       去 AI 味引擎：规则表、体检、改写、标点规整（纯函数，无宿主依赖）
lib/client.js       浏览器半边：conversation.input.left 里的按钮 + body 上的浮层
locale/{zh,en}.json 面板标题/描述
icon.svg
test/gate.test.mjs  闸门行为回归测试（假 ctx 复刻 ToolsService 语义）
test/deslop.test.mjs 去 AI 味引擎 + HTTP 接口回归测试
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

`deslop.test.mjs` 14 组用例，覆盖：受保护内容字节不变（含路径里的 `--`）、light 一个
字节不改但照样出清单、normal 只删引导语、max 删分句而不误删主干、台词保护、
规则开关的两种形状（扁平 / 分档）、元信息完整、标点规整、边界（空串 / 未知档位 /
第二遍不反弹）、HTTP 状态往返与深合并、preview 的三种用法、导出名稳定，
以及三组专门锁回归的：

- `#4b` 纯口号分句删除的四条边界（实词 / 句首 / 整句口号 / 单分句）和「分句不能粘一起」；
- `#4c` **反例回归**：11 条实测被旧版改坏的句子必须一字不动（「他不是别人，是他亲哥」
  「不是怕她，是怕她真的会动手」「这意味着什么？」「他这一夜注定要失眠，但他不在乎」
  「命运的齿轮，从他出生那天起就咬得死死的」……），外加 3 条「整句纯套话仍要删」
  和 2 条混合句的正例 —— 守卫不是把功能关掉；
- 长度闸：同一条规则对「这一夜，注定无人入眠。」（删）和「这一夜注定不平凡，他杀了人。」
  （留）必须给出不同结果。

## 接口

- `GET /api/wenfeng/state?session=<id>` →
  `{ ok, rev, tools, tone, deslop:{strength,punct,rules}, tones[], strengths[], rules[] }`
  （`rules` 是当前档位的检查项清单，只在选了档位时非空）
- `POST /api/wenfeng/state` `{ session, tools?, tone?, deslop? }` →
  更新并立刻对活着的 agent 生效。`deslop` 深合并，可以只给 `{strength:'max'}`
  或 `{rules:{office:{percent:false}}}`
- `GET /api/wenfeng/check?session=<id>` → `{ ok, rev, session, state, gate, toolCount, tools, error }`
  （诊断用，走 `tools.definitions()`，不碰 executor；`gate: true` 表示工具关着且口子挂上了，
  此时 `tools` 应该恰好是 `["wenfeng_tools_on"]`）
- `POST /api/wenfeng/preview`
  `{ text, session?, mode?, strength?, punct?, rules?, lintOnly?, punctOnly? }` →
  `{ ok, mode, strength, text, stats, original }`；`lintOnly` 只回清单，`punctOnly` 只规整标点

四个接口都带 `rev`，值是 `lib/index.js` 里 `REV` 常量的副本。改完插件查一下 `rev` 有没有变，
是判断「宿主到底加载的是新代码还是旧代码」最快的手段 —— 没变就说明宿主没重载。
