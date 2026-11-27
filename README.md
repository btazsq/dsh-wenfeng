# dsh-wenfeng

在对话框里改文风。输入框左侧多一个「文风」按钮，点开是个二级菜单：

1. **工具定义语句开关**（默认「完整」）。切到「精简」之后，**工具照旧能调用**，变的只是发给模型的声明文本：描述压成一句话（≤100 字，按词边界截断），参数 schema 里的 `description` / `title` / `examples` / `$comment` 全部摘掉，`type` / `properties` / `required` / `enum` / `items` / `$defs` 一个不少 —— 模型仍然知道每个参数是什么类型、该填什么，只是不再读到长篇注解。目的就是让工具定义少干扰文风。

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
```

## 测试

```bash
node test/shadow.test.mjs
```

覆盖：默认不改声明（影子数 0）、切精简后每个可见工具都有同名影子且
`description` 被压短、`parameters` 里再无 `description`、但 `type`/`required` 保留、
工具本身仍可 `execute` 并拿到与原来一致的结果、切回完整后影子撤干净、
`tools/change` 后有新工具能补上影子、`record.dispose()` 后工具全恢复、
全程 `setExecutor` 调用次数为 0、`/check` 不崩。

## 接口

- `GET /api/wenfeng/state?session=<id>` → `{ ok, rev, tools, tone, tones[] }`
- `POST /api/wenfeng/state` `{ session, tools?, tone? }` → 更新并立刻对活着的 agent 生效
- `GET /api/wenfeng/check?session=<id>` → `{ ok, rev, session, state, slim, shadowCount, shadows, toolCount, tools, error }`（诊断用，走 `tools.definitions()`，不碰 executor）
- `POST /api/wenfeng/preview` `{ text, strength?, seed? }` → `{ ok, text, stats, original }`
