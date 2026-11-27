# dsh-wenfeng

在对话框里改文风。输入框左侧多一个「文风」按钮，点开是个二级菜单：

1. **工具定义语句开关**（默认「完整」）。切到「精简」之后，**工具照旧能调用**，变的只是发给模型的声明文本：描述压成一句话（≤100 字，按词边界截断），参数 schema 里的注解键 `description` / `title` / `examples` / `$comment` / `markdownDescription` 全部摘掉，`type` / `properties` / `required` / `enum` / `items` / `$defs` 一个不少 —— 模型仍然知道每个参数是什么类型、该填什么，只是不再读到长篇注解。目的就是让工具定义少干扰文风。

   **参数名不会被误删**：`properties` / `$defs` / `definitions` / `dependentSchemas` 这几处的**键名是参数名**，不是注解，所以整棵映射的键原样保留，只进去清它下面的注解。这一点有专门的回归用例（`#11`）锁住 —— 早期实现在这里翻过车：`pwsh` 的参数恰好有一个叫 `description`，被当成注解整条删掉，而 `required: ["description"]` 还留着，模型于是看到一个没有定义却必填的参数。同理 `default` / `const` / `enum` 里是数据不是 schema，原样保留。

   做法是在 **agent 自己的 scope 里 `tools.register()` 一份同名影子定义**。`view(scope)` 里 own 层无条件覆盖 inherited 的 `visible`/`registrations`（`dsh-tools/lib/index.js:497-501`），而工具声明只由 ToolsService 构造函数的 provider 投影 `definitions(scope)`（`:418-424`、`:579-581`），所以影子直接替换掉模型看到的声明；`executable()` 拿到的也是这份影子，它把 `execute` / `output` / `when` / `timeoutMs` / `isConcurrencySafe` / `finalizeContent` / `projectContent` 全部原样转发，执行与结果渲染一字未改。撤销就是调 `register()` 返回的 disposer。

   **绝不用 `tools.setExecutor()`**。旧版（`mute-v1`）塞过一个 `describe()` 返回空 schemas 的 executor，它的 effect teardown 只做 `record.executor = void 0` 而 record 留在 `scoped` 里；`selectExecutor(scope)` 沿 scope 链找到第一个存在的 record 就停、拿不到就抛 `ToolExecutorUnavailableError`，于是插件一卸载/热重载，该会话每轮 `turn/start` 都在 `systemPrompt.assemble()` 里炸掉。

   **也不用 `tools.restrict({ allow: [] })`**（`restrict-v2` 试过）。restriction 作用于 `view().visible`，工具会整个从可见集合消失，模型根本调不到 —— 实测表现是「一开插件就不能调用工具」。影子注册只改声明，不动可见性。
2. **文风优化器下拉**。目前一档：**鱼群拓扑（人味）**，参考 [MX3a48c5/dsh-fish-tone](https://github.com/MX3a48c5/dsh-fish-tone)。

设置是**按会话**存的，写在插件目录的 `state.json`（可用 `DSH_WENFENG_STATE` 改路径）。

## 鱼群拓扑这一档做了什么

两半：

- **提示词**：在系统提示词里挂一节「说话的松紧」（order 921），让模型自己就这么说话 —— 犹豫半秒、句尾小尾巴、少而精的废话、语病配额、事实不动、关系词挂出来、要求严谨时整节失效。
- **确定性工具 `wenfeng_tone`**：把已经写好的话往人的方向掰一点点。正反两遍扫描（双向鱼群拓扑）：正向只跟前面一句握手（挂尾巴，邻居挂了我更容易挂），反向只跟后面一句握手（学犹豫）。跳过代码块、行内代码、URL、路径、表格、标题、列表。同一个 `seed` + 同一段文字 → 同一个结果。

`strength`: `off` / `light`（默认）/ `normal` / `max`。

## 结构

```
package.json        dsh.bundle.patch + dsh.client（web）
cordis.patch.yml    bundle patch 层
lib/index.js        宿主半边：状态、按会话挂载、工具定义影子、/api/wenfeng
lib/client.js       浏览器半边：conversation.input.left 里的按钮 + body 上的浮层
locale/{zh,en}.json 面板标题/描述
icon.svg
test/shadow.test.mjs    行为回归测试（假 ctx 复刻 ToolsService 语义）
tools/asar.mjs      从 app.asar 里抽源码用的读取器（调试辅助）
tools/zstd.mjs      解多帧 zstd 会话日志（调试辅助）
tools/compare-slim.mjs / family-slim.mjs / verify-slim.mjs   精简效果与正确性核查（调试辅助）
```

## 测试

```bash
node test/shadow.test.mjs
```

覆盖：默认不改声明（影子数 0）、切精简后每个可见工具都有同名影子且
`description` 被压短、`parameters` 里注解 `description` 被清空但**名叫 `description` 的参数本身保留**
（`#11`，配合 `required` 一起校验）、工具本身仍可 `execute` 并拿到与原来一致的结果、
切回完整后影子撤干净、`tools/change` 后有新工具能补上影子、
插件自己的 `wenfeng_tone` 也受开关管（`#12`，own-scope 工具不走通用影子，单独处理）、
`record.dispose()` 后工具全恢复、全程 `setExecutor` 调用次数为 0、`/check` 不崩。

## 精简能压到多少

以 80 个工具的真实声明为例（`tools/compare-slim.mjs` / `tools/family-slim.mjs` 可复算）：

| 形态 | 声明字节 | 说明 |
|---|---|---|
| 完整 | ~74.5 KB | 原样 |
| 精简 | ~25.7 KB | 描述压成一句、注解全清 |

剩下的大头是**结构本身**：参数 schema 里的 `type` / `properties` / `required` / `enum` 必须留，否则模型填不对参数。其中 `agent_teams_*` 14 个工具就占了约 27%（单 `agent_teams_update_task` 的 schema 就有 1297 字节），因为它的嵌套对象/数组带了大量 `required` 与 `enum`。

还有一个容易被误读的地方：**工具定义的「占比」完全取决于分母**。在一个刚开的、只有一两轮对话的会话里，输入总量只有 40 KB 左右，25 KB 的工具声明自然占到 60%；同一个会话聊到几百 KB 之后，占比会掉到 1% 以下。所以看到高占比先看对话长度，再判断是不是精简失效。

## 接口

- `GET /api/wenfeng/state?session=<id>` → `{ ok, rev, tools, tone, tones[] }`
- `POST /api/wenfeng/state` `{ session, tools?, tone? }` → 更新并立刻对活着的 agent 生效
- `GET /api/wenfeng/check?session=<id>` → `{ ok, rev, session, state, slim, shadowCount, shadows, toolCount, tools, error }`（诊断用，走 `tools.definitions()`，不碰 executor）
- `POST /api/wenfeng/preview` `{ text, strength?, seed? }` → `{ ok, text, stats, original }`
