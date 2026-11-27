# dsh-wenfeng

在对话框里改文风，顺带管住工具调用。输入框左侧多一个「文风」按钮，点开是个二级菜单：

1. **工具调用开关**（默认「开」）。关掉之后，这个会话里**只剩一个工具**能用：
   「工具定义开启」（`wenfeng_tools_on`）。模型调用它，就把本会话的工具调用重新打开，
   其余工具一次性全部回来。开关工具只在关着的时候存在，打开之后它自己就消失了。
2. **文风优化器下拉**。目前一档：**鱼群拓扑（人味）**，参考 [MX3a48c5/dsh-fish-tone](https://github.com/MX3a48c5/dsh-fish-tone)。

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

顺带一提：`wenfeng_tone` 也是 own-scope 工具，绕开 restriction，所以关掉工具调用时
它干脆不注册 —— 否则「只想留一个口子」会变成「口子 + 文风工具」。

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

## 鱼群拓扑这一档做了什么

两半：

- **提示词**：在系统提示词里挂一节「说话的松紧」（order 921），让模型自己就这么说话 —— 犹豫半秒、句尾小尾巴、少而精的废话、语病配额、事实不动、关系词挂出来、要求严谨时整节失效。
- **确定性工具 `wenfeng_tone`**：把已经写好的话往人的方向掰一点点。正反两遍扫描（双向鱼群拓扑）：正向只跟前面一句握手（挂尾巴，邻居挂了我更容易挂），反向只跟后面一句握手（学犹豫）。跳过代码块、行内代码、URL、路径、表格、标题、列表。同一个 `seed` + 同一段文字 → 同一个结果。

`strength`：`off` / `light`（默认）/ `normal` / `max`。

## 结构

```
package.json        dsh.bundle.patch + dsh.client（web）
cordis.patch.yml    bundle patch 层
lib/index.js        宿主半边：状态、按会话挂载、工具调用闸门、/api/wenfeng
lib/client.js       浏览器半边：conversation.input.left 里的按钮 + body 上的浮层
locale/{zh,en}.json 面板标题/描述
icon.svg
test/gate.test.mjs  行为回归测试（假 ctx 复刻 ToolsService 语义）
tools/asar.mjs      从 app.asar 里抽源码用的读取器（调试辅助）
tools/zstd.mjs      解多帧 zstd 会话日志（调试辅助）
```

## 测试

```bash
node test/gate.test.mjs
```

12 组用例，全部对照真实 `ToolsService` 语义搭的假 ctx（`view()` 的 inherited/own
规则、`admits()`、`restrict()` 的校验、`register()` 触发 `tools/change`、
`selectExecutor` 空 record 抛错）。覆盖：

- 默认开着：工具全在、没有 restriction、没有 own 工具
- 关掉后**只看得见一个** `wenfeng_tools_on`，原来的工具连 `execute` 都调不到
- 调用口子 → 工具全部回来、restriction 撤掉、口子自己消失、状态写成「开」
- 连关两次不叠 restriction / 不叠口子
- 关着的时候装了新工具，新工具同样被同一条 `allow: []` 盖住（不需要重挂）
- 文风 + 关工具：提示词节在，但 `wenfeng_tone` 不挂
- 文风 + 开工具：`wenfeng_tone` 挂上且可执行
- **挂闸门失败（register 抛错）→ 工具保持全开**，修好后下一次 `tools/change` 能正常关上
- `record.dispose()`（插件被关 / 热重载）后工具全恢复，`selectExecutor` 不抛、拿到的仍是部署默认 executor
- 全程 `setExecutor` 调用次数为 0
- `/check` 在人为制造的坏 executor 状态下仍能正常回答
- UI 接口往返三轮开关，每次都干净

## 接口

- `GET /api/wenfeng/state?session=<id>` → `{ ok, rev, tools, tone, tones[] }`
- `POST /api/wenfeng/state` `{ session, tools?, tone? }` → 更新并立刻对活着的 agent 生效
- `GET /api/wenfeng/check?session=<id>` → `{ ok, rev, session, state, gate, toolCount, tools, error }`
  （诊断用，走 `tools.definitions()`，不碰 executor；`gate: true` 表示工具关着且口子挂上了，
  此时 `tools` 应该恰好是 `["wenfeng_tools_on"]`）
- `POST /api/wenfeng/preview` `{ text, strength?, seed? }` → `{ ok, text, stats, original }`
