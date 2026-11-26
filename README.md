# dsh-wenfeng

在对话框里改文风。输入框左侧多一个「文风」按钮，点开是个二级菜单：

1. **工具调用开关**（默认开）。关掉之后，插件从**模型看到的上下文**里把 inherited 工具声明全部摘掉 —— 走 `agent.ctx.tools.restrict({ allow: [] })`，这是 DSH 里唯一被支持的「减法」（`systemPrompt.tools()` 只能加，`system-prompt/assemble` 只改呈现，工具声明归 provider 所有）。

   **绝不用 `tools.setExecutor()`**。旧版（`mute-v1`）塞过一个 `describe()` 返回空 schemas 的 executor，它的 effect teardown 只做 `record.executor = void 0` 而 record 留在 `scoped` 里；`selectExecutor(scope)` 沿 scope 链找到第一个存在的 record 就停、拿不到就抛 `ToolExecutorUnavailableError`，于是插件一卸载/热重载，该会话每轮 `turn/start` 都在 `systemPrompt.assemble()` 里炸掉。`restrict` 不占 executor，撤销只是移除一层 restriction，最差结果是「工具没藏全」，不会让会话打不开。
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
lib/index.js        宿主半边：状态、按会话挂载、工具摘除、/api/wenfeng
lib/client.js       浏览器半边：conversation.input.left 里的按钮 + body 上的浮层
locale/{zh,en}.json 面板标题/描述
icon.svg
test/restrict.test.mjs  行为回归测试（假 ctx 复刻 ToolsService 语义）
tools/asar.mjs      从 app.asar 里抽源码用的读取器（调试辅助）
```

## 测试

```bash
node test/restrict.test.mjs
```

九个用例覆盖：默认不改工具、关工具后只多一层 `allow: []` restriction、开回来能撤干净、
`tools/change` 后新装工具仍被盖住、文风与工具开关互不影响、`record.dispose()` 之后
`selectExecutor` 仍拿得到部署默认 executor（崩溃回归点）、全程 `setExecutor` 调用次数为 0、
`/check` 在 executor 缺席时不崩。

## 接口

- `GET /api/wenfeng/state?session=<id>` → `{ ok, rev, tools, tone, tones[] }`
- `POST /api/wenfeng/state` `{ session, tools?, tone? }` → 更新并立刻对活着的 agent 生效
- `GET /api/wenfeng/check?session=<id>` → `{ ok, rev, session, state, strip, toolCount, tools, error }`（诊断用，走 `tools.definitions()`，不碰 executor）
- `POST /api/wenfeng/preview` `{ text, strength?, seed? }` → `{ ok, text, stats, original }`
