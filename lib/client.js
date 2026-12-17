window.__ModuleLoader__.load({
  id: 'dsh-wenfeng',
  factory: (require) => {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement

    const NS = 'dsh-wenfeng'
    const CSS_ID = 'dsh-wenfeng/client.css'

    const ZH = {
      title: '文风',
      tools: '工具调用',
      toolsOn: '开',
      toolsOff: '关',
      toolsHint: '关掉之后这个会话只剩一个「工具定义开启」工具，调用它就把工具全部恢复',
      ask: '向用户提问',
      askOn: '开',
      askOff: '关',
      askHint: '开着时，写小说遇到只有作者能拍板的事会用 wenfeng_ask 问你；关着时不提这些东西，不占上下文',
      tone: '去 AI 味',
      toneHint: '选一档，模型写的时候就按这一档的规矩来；下面的参数只影响这一档',
      off: '默认（不加料）',
      params: '参数',
      strength: '力度',
      strengthHint: '轻：只提示不改字；中：删空话；强：连句式一起改',
      settings: '写的时候按这些来',
      settingsHint: '这些直接进系统提示词，影响模型一开始怎么写，不只是改稿',
      skillHint: '这一档还带一份深度手册，模型会自己调 skill 加载：',
      punct: '规整标点',
      punctHint: '省略号统一成「……」、破折号统一成「——」；办公档还会把「」换成“”',
      rules: '检查项',
      rulesHint: '取消勾选就不再检查这一项，也不会去改它',
      rulesAll: '全选',
      rulesNone: '全不选',
      tryTitle: '试一段',
      tryPlaceholderHtml: '把一段文字粘在这里，看看改完什么样',
      tryRun: '试',
      tryClear: '清空',
      tryEmpty: '先粘一段文字',
      tryWait: '处理中…',
      score: 'AI 味指数',
      scoreHint: '粗指标，改前改后各看一次，降下来就是有效果',
      before: '改前',
      after: '改后',
      changed: '改动了',
      unchanged: '没有可改的地方',
      loading: '读取中…',
      loadFailed: '读不到设置，面板暂时不可用',
      saveFailed: '没保存成功，已退回原来的值',
      previewFailed: '试改失败',
    }

    const EN = {
      title: 'Style',
      tools: 'Tool calls',
      toolsOn: 'On',
      toolsOff: 'Off',
      toolsHint: 'When off, only the wenfeng_tools_on tool remains; call it to bring every tool back',
      ask: 'Ask the author',
      askOn: 'On',
      askOff: 'Off',
      askHint: 'When on, fiction writing can use wenfeng_ask for choices only the author can make; when off nothing is mentioned',
      tone: 'De-AI',
      toneHint: 'Pick a mode; the model writes by its rules. The parameters below apply to that mode',
      off: 'Default (plain)',
      params: 'Parameters',
      strength: 'Strength',
      strengthHint: 'Light: report only. Medium: drop filler. Strong: reshape sentences too',
      settings: 'How it writes',
      settingsHint: 'These go straight into the system prompt, so they shape the first draft',
      skillHint: 'This mode ships a deeper manual the model loads with skill:',
      punct: 'Normalize punctuation',
      punctHint: 'Ellipses become ……, dashes become ——; office mode also swaps 「」 for “”',
      rules: 'Checks',
      rulesHint: 'Uncheck to stop checking and stop touching that pattern',
      rulesAll: 'All',
      rulesNone: 'None',
      tryTitle: 'Try a passage',
      tryPlaceholderHtml: 'Paste a passage here to see what changes',
      tryRun: 'Try',
      tryClear: 'Clear',
      tryEmpty: 'Paste some text first',
      tryWait: 'Working…',
      score: 'AI-ish score',
      scoreHint: 'A rough gauge; compare before and after',
      before: 'Before',
      after: 'After',
      changed: 'changed',
      unchanged: 'nothing to change',
      loading: 'Loading…',
      loadFailed: 'Could not read settings; the panel is unavailable',
      saveFailed: 'Save failed; reverted to the previous value',
      previewFailed: 'Preview failed',
    }

    const CSS = `
[data-wenfeng] { position: relative; display: inline-flex; align-items: center; }
[data-wenfeng] * { box-sizing: border-box; }
[data-wenfeng-btn] {
  display: inline-flex; align-items: center; gap: 5px;
  height: 26px; padding: 0 8px; border-radius: 7px;
  border: 1px solid transparent; background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 12px; line-height: 1; cursor: pointer;
  font-family: inherit; white-space: nowrap;
  transition: background .12s ease, color .12s ease, border-color .12s ease;
}
[data-wenfeng-btn]:hover {
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.12));
  color: var(--dsw-alias-label-primary, #111827);
}
[data-wenfeng-btn][data-open] {
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.12));
  color: var(--dsw-alias-label-primary, #111827);
  border-color: var(--dsw-alias-border-l1, rgba(127,127,127,.2));
}
[data-wenfeng-btn][data-active] { color: var(--dsw-alias-brand-primary, #3b82f6); }
[data-wenfeng-btn] svg { display: block; flex: none; }

[data-wenfeng-panel] {
  position: fixed; z-index: 2147483000;
  width: 320px;
  max-height: min(78vh, 720px);
  display: flex; flex-direction: column;
  overflow: hidden;
  padding: 10px; border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.24));
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1, #fff));
  color: var(--dsw-alias-label-primary, #111827);
  box-shadow: 0 12px 32px rgba(0,0,0,.18), 0 2px 6px rgba(0,0,0,.08);
  font-size: 12px; line-height: 1.5;
  font-family: inherit;
  backdrop-filter: saturate(1.1) blur(8px);
  overscroll-behavior: contain;
}
[data-wenfeng-panel] [data-wf-title] {
  font-size: 11px; font-weight: 600; letter-spacing: .02em;
  color: var(--dsw-alias-label-secondary, #6b7280);
  padding: 1px 2px 8px;
  flex: none;
}
[data-wenfeng-panel] [data-wf-body] {
  flex: 1 1 auto; min-height: 0;
  overflow-y: auto; overscroll-behavior: contain;
  margin: 0 -4px; padding: 0 4px;
}
/* 折叠分组：每组一个标题行（按钮），点开才展开内容 */
[data-wf-group] {
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.16));
  margin-top: 6px;
}
[data-wf-group]:first-child { border-top: none; margin-top: 0; }
[data-wf-grouphead] {
  display: flex; align-items: center; gap: 6px; width: 100%;
  border: none; background: none; cursor: pointer;
  padding: 9px 2px; font: inherit; text-align: left;
  color: var(--dsw-alias-label-primary, inherit);
  font-size: 12px; font-weight: 600;
}
[data-wf-grouphead]:hover { color: var(--dsw-alias-brand-primary, #3b82f6); }
[data-wf-grouphead] [data-wf-caret] {
  flex: none; width: 10px; height: 10px; transition: transform .16s ease;
  color: var(--dsw-alias-label-secondary, #9ca3af);
}
[data-wf-grouphead][data-open] [data-wf-caret] { transform: rotate(90deg); }
[data-wf-grouphead] [data-wf-gsum] {
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-weight: 400; font-size: 11px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  text-align: right;
}
[data-wf-groupbody] { padding: 0 2px 8px; }
[data-wenfeng-panel] [data-wf-sep] {
  height: 1px; margin: 0 -2px 9px;
  background: var(--dsw-alias-border-l1, rgba(127,127,127,.16));
}
[data-wenfeng-panel] [data-wf-row] {
  display: flex; align-items: center; justify-content: space-between;
  gap: 10px; padding: 3px 2px;
}
[data-wenfeng-panel] [data-wf-label] { font-size: 12.5px; }
[data-wenfeng-panel] [data-wf-hint] {
  font-size: 11px; line-height: 1.45; padding: 2px 2px 0;
  color: var(--dsw-alias-label-secondary, #6b7280);
}
[data-wenfeng-panel] [data-wf-block] { padding: 6px 2px 2px; }
[data-wenfeng-panel] [data-wf-error] {
  margin-top: 8px; font-size: 11px;
  color: var(--dsw-alias-state-error-primary, #dc2626);
}

/* 滑动开关：38x22 的轨道，14 的圆点平移 16 */
[data-wf-switchwrap] { display: inline-flex; align-items: center; gap: 7px; flex: none; }
[data-wf-state] {
  font-size: 11px; min-width: 24px; text-align: right;
  color: var(--dsw-alias-label-secondary, #6b7280);
}
[data-wf-sw] {
  position: relative; flex: none;
  width: 38px; height: 22px; padding: 0;
  border: none; border-radius: 11px; cursor: pointer;
  background: var(--dsw-alias-border-l2, rgba(127,127,127,.35));
  transition: background .16s ease;
  font: inherit;
}
[data-wf-sw]::after {
  content: ''; position: absolute; top: 4px; left: 4px;
  width: 14px; height: 14px; border-radius: 50%;
  background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.25);
  transition: transform .16s ease;
}
[data-wf-sw][data-on] { background: var(--dsw-alias-brand-primary, #3b82f6); }
[data-wf-sw][data-on]::after { transform: translateX(16px); }
[data-wf-sw]:disabled { opacity: .55; cursor: default; }
[data-wf-sw]:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #3b82f6); outline-offset: 2px; }

[data-wf-select] {
  width: 100%; height: 30px; padding: 0 26px 0 9px;
  border-radius: 8px; cursor: pointer;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.28));
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  font-size: 12.5px; font-family: inherit;
  appearance: none; -webkit-appearance: none;
  background-image: linear-gradient(45deg, transparent 50%, currentColor 50%), linear-gradient(135deg, currentColor 50%, transparent 50%);
  background-position: calc(100% - 14px) 13px, calc(100% - 9px) 13px;
  background-size: 5px 5px, 5px 5px;
  background-repeat: no-repeat;
}
[data-wf-select]:disabled { opacity: .6; cursor: default; }
[data-wf-select]:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #3b82f6); outline-offset: 1px; }

/* 参数区 */
[data-wf-params] { padding: 2px 2px 0; }
[data-wf-sub] {
  font-size: 11px; font-weight: 600; letter-spacing: .02em;
  color: var(--dsw-alias-label-secondary, #6b7280);
  padding: 8px 0 5px;
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
}
[data-wf-sub] [data-wf-mini] {
  display: inline-flex; gap: 8px;
}
[data-wf-mini] button {
  border: none; background: none; padding: 0; cursor: pointer;
  font: inherit; font-size: 11px;
  color: var(--dsw-alias-brand-primary, #3b82f6);
}
[data-wf-mini] button:disabled { color: var(--dsw-alias-label-secondary, #9ca3af); cursor: default; }

/* 力度：三格分段选择器 */
[data-wf-seg] {
  display: grid; grid-template-columns: repeat(3, 1fr); gap: 3px;
  padding: 3px; border-radius: 9px;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.1));
}
[data-wf-seg] button {
  border: none; border-radius: 7px; cursor: pointer;
  padding: 5px 2px; font: inherit; font-size: 11.5px;
  background: transparent; color: var(--dsw-alias-label-secondary, #6b7280);
  transition: background .12s ease, color .12s ease;
  white-space: nowrap;
}
[data-wf-seg] button[data-on] {
  background: var(--dsw-alias-bg-layer-1, #fff);
  color: var(--dsw-alias-label-primary, #111827);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0,0,0,.12);
}
[data-wf-seg] button:disabled { opacity: .55; cursor: default; }
/* 选项多于三个时（比如办公档的文种）改成两列流式，不然一格挤不下两个字以上 */
[data-wf-seg][data-wf-flow] {
  display: flex; flex-wrap: wrap; gap: 3px;
}
[data-wf-seg][data-wf-flow] button {
  flex: 1 1 calc(50% - 3px); min-width: 0;
}
[data-wf-param] { padding-top: 8px; }

/* 检查项：两列网格，每项一个勾选 + 名字 */
[data-wf-rules] {
  display: grid; grid-template-columns: 1fr 1fr; gap: 2px 6px;
  padding: 1px 0 2px;
}
[data-wf-check] {
  display: flex; align-items: center; gap: 5px;
  padding: 3px 3px; border-radius: 6px; cursor: pointer;
  font-size: 11.5px; line-height: 1.3;
  color: var(--dsw-alias-label-primary, inherit);
  user-select: none;
}
[data-wf-check]:hover { background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.1)); }
[data-wf-check] input {
  margin: 0; width: 12px; height: 12px; flex: none;
  accent-color: var(--dsw-alias-brand-primary, #3b82f6);
  cursor: pointer;
}
[data-wf-check][data-hard] span { font-weight: 600; }
[data-wf-check] span {
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
[data-wf-rulehint] {
  font-size: 10.5px; line-height: 1.45; padding: 4px 2px 0;
  color: var(--dsw-alias-label-secondary, #6b7280);
  min-height: 15px;
}

/* 试一段 */
[data-wf-try] { width: 100%; }
[data-wf-textarea] {
  width: 100%; min-height: 60px; max-height: 140px; resize: vertical;
  padding: 6px 8px; border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.28));
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  font: inherit; font-size: 11.5px; line-height: 1.5;
}
[data-wf-textarea]:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #3b82f6); outline-offset: 0; }
[data-wf-trybar] {
  display: flex; align-items: center; gap: 6px; padding: 6px 0 0;
}
[data-wf-trybar] button {
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.28));
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  border-radius: 7px; padding: 3px 10px; font: inherit; font-size: 11.5px;
  cursor: pointer;
}
[data-wf-trybar] button[data-primary] {
  background: var(--dsw-alias-brand-primary, #3b82f6);
  border-color: transparent; color: #fff;
}
[data-wf-trybar] button:disabled { opacity: .55; cursor: default; }
[data-wf-trybar] [data-wf-grow] { flex: 1; }
[data-wf-out] {
  margin-top: 6px; padding: 6px 8px; border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.08));
  font-size: 11.5px; line-height: 1.5;
  white-space: pre-wrap; word-break: break-word;
  max-height: 160px; overflow-y: auto;
}
[data-wf-metrics] {
  display: flex; align-items: center; gap: 8px;
  padding: 6px 2px 0; font-size: 11px;
  color: var(--dsw-alias-label-secondary, #6b7280);
}
[data-wf-metrics] b { color: var(--dsw-alias-label-primary, #111827); font-weight: 600; }
[data-wf-arrow] { font-size: 11px; }
`

    function ensureCss() {
      if (typeof document === 'undefined') return () => {}
      const existing = document.querySelector('style[data-plugin-css="' + CSS_ID + '"]')
      if (existing) return () => {}
      const tag = document.createElement('style')
      tag.dataset.plugin = 'dsh-wenfeng'
      tag.dataset.pluginCss = CSS_ID
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => {
        try {
          tag.remove()
        } catch (_) {
          /* 已经被移走了 */
        }
      }
    }

    function Glyph() {
      // 一支笔 + 一点“人气”的波纹
      return h(
        'svg',
        { width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M3.2 12.8 4 9.9l5.6-5.6 2.1 2.1L6.1 12l-2.9.8Z' }),
        h('path', { d: 'M11.4 2.7a1.5 1.5 0 0 1 2.1 2.1' })
      )
    }

    /** 服务端给的默认值，网络回来之前先用它渲染，免得面板闪一下空白。 */
    const EMPTY_DESLOP = {
      strength: 'normal',
      punct: true,
      rules: { office: {}, novel: {} },
      params: { office: {}, novel: {} },
    }

    function shapeOf(data) {
      return {
        tools: data.tools !== false,
        ask: data.ask === true,
        tone: data.tone || 'off',
        deslop: data.deslop && typeof data.deslop === 'object'
          ? {
              strength: data.deslop.strength || 'normal',
              punct: data.deslop.punct !== false,
              rules: data.deslop.rules && typeof data.deslop.rules === 'object'
                ? { office: data.deslop.rules.office || {}, novel: data.deslop.rules.novel || {} }
                : { office: {}, novel: {} },
              params: data.deslop.params && typeof data.deslop.params === 'object'
                ? { office: data.deslop.params.office || {}, novel: data.deslop.params.novel || {} }
                : { office: {}, novel: {} },
            }
          : EMPTY_DESLOP,
        tones: Array.isArray(data.tones) ? data.tones : [],
        strengths: Array.isArray(data.strengths) ? data.strengths : [],
        rules: Array.isArray(data.rules) ? data.rules : [],
        params: Array.isArray(data.params) ? data.params : [],
        // 技能：服务端只在真的挂上了技能时才给 name；skills 表示技能服务本身在不在。
        skill: data.skill && data.skill.name ? data.skill : null,
        skills: data.skills === true,
      }
    }

    /** 读 / 写这个会话的设置。服务端没起来时面板显示错误但不炸。 */
    function useWenfengState(sessionId) {
      const [state, setState] = React.useState(null)
      const [error, setError] = React.useState(null)
      const alive = React.useRef(true)

      React.useEffect(function () {
        alive.current = true
        return function () {
          alive.current = false
        }
      }, [])

      const load = React.useCallback(
        function () {
          if (!sessionId) return
          fetch('/api/wenfeng/state?session=' + encodeURIComponent(sessionId), { credentials: 'same-origin' })
            .then(function (res) {
              return res.ok ? res.json() : Promise.reject(new Error('HTTP ' + res.status))
            })
            .then(function (data) {
              if (!alive.current || !data || data.ok === false) return
              setState(shapeOf(data))
              setError(null)
            })
            .catch(function () {
              if (alive.current) setError('load')
            })
        },
        [sessionId]
      )

      React.useEffect(
        function () {
          load()
        },
        [load]
      )

      const save = React.useCallback(
        function (patch) {
          if (!sessionId) return
          const before = state
          setState(function (prev) {
            if (!prev) return prev
            // 深合并一层就够了：patch 只有 tools / tone / deslop 三个键。
            // deslop 里的 rules 和 params 都按档位分桶，所以各自再合一层，
            // 不然「只改一个参数」会把这个档的其它参数一起冲掉。
            return Object.assign({}, prev, patch.deslop
              ? { deslop: Object.assign({}, prev.deslop, patch.deslop, {
                  rules: Object.assign({}, prev.deslop.rules, patch.deslop.rules || {}),
                  params: Object.assign({}, prev.deslop.params, patch.deslop.params || {}),
                }) }
              : patch)
          })
          fetch('/api/wenfeng/state', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(Object.assign({ session: sessionId }, patch)),
          })
            .then(function (res) {
              return res.ok ? res.json() : Promise.reject(new Error('HTTP ' + res.status))
            })
            .then(function (data) {
              if (!alive.current) return
              if (!data || data.ok === false) throw new Error('rejected')
              setState(shapeOf(data))
              setError(null)
            })
            .catch(function () {
              if (!alive.current) return
              setState(before)
              setError('save')
            })
        },
        [sessionId, state]
      )

      return { state, error, save }
    }

    /**
     * 参数名跟着界面语言走。<html lang> 由宿主按设置写入，拿不到就退回浏览器语言。
     * 只用于挑「中文名 / 英文名」，不影响功能。
     */
    function isEnglish() {
      try {
        const doc = typeof document !== 'undefined' ? document.documentElement : null
        const tag = (doc && doc.getAttribute && doc.getAttribute('lang')) || ''
        if (tag) return !/^zh/i.test(tag)
      } catch (_) { /* 拿不到就往下走 */ }
      try {
        return !/^zh/i.test(navigator.language || '')
      } catch (_) {
        return false
      }
    }

    /** 折叠分组：标题行点击展开/收起。open 是默认态，用户点过之后归自己管。 */
    function Collapsible(props) {
      const { title, summary, defaultOpen } = props
      const [open, setOpen] = React.useState(!!defaultOpen)
      return h(
        'div',
        { 'data-wf-group': '' },
        h(
          'button',
          {
            type: 'button',
            'data-wf-grouphead': '',
            'data-open': open ? '' : undefined,
            'aria-expanded': open ? 'true' : 'false',
            onClick: function () {
              setOpen(function (v) {
                return !v
              })
            },
          },
          h(
            'svg',
            { 'data-wf-caret': '', viewBox: '0 0 12 12', fill: 'none', 'aria-hidden': 'true' },
            h('path', {
              d: 'M4.5 2.5 L8 6 L4.5 9.5',
              stroke: 'currentColor',
              'stroke-width': '1.6',
              'stroke-linecap': 'round',
              'stroke-linejoin': 'round',
            })
          ),
          h('span', null, title),
          summary ? h('span', { 'data-wf-gsum': '' }, summary) : null
        ),
        open ? h('div', { 'data-wf-groupbody': '' }, props.children) : null
      )
    }

    /**
     * 写作参数：这些直接进系统提示词，影响模型一开始怎么写。
     *
     * 和下面的「力度 / 检查项」不是一回事 —— 那两个也进提示词，但主要是改稿和自查；
     * 这里选的是「叙述视角、题材、节奏」这类一写就定死的东西，改稿阶段掰不回来。
     */
    function Settings(props) {
      const { t, state, save, mode } = props
      const defs = state && state.params && state.params.length ? state.params : []
      if (defs.length === 0) return null
      const chosen = (state.deslop.params && state.deslop.params[mode]) || {}
      const lang = isEnglish() ? 'en' : 'zh'

      const setParam = function (id, value) {
        const bucket = Object.assign({}, chosen)
        bucket[id] = value
        const patch = { params: { office: {}, novel: {} } }
        patch.params[mode] = bucket
        save({ deslop: patch })
      }

      const pick = function (obj) {
        if (!obj) return ''
        if (lang === 'en' && obj.labelEn) return obj.labelEn
        return obj.label || obj.id || ''
      }

      return h(
        'div',
        null,
        defs.map(function (p) {
          if (p.type === 'switch') {
            const on = chosen[p.id] !== undefined ? chosen[p.id] !== false : p.default !== false
            return h(
              'div',
              { key: p.id, 'data-wf-row': '', style: { paddingTop: '6px' } },
              h('span', { 'data-wf-label': '' }, pick(p)),
              h(
                'span',
                { 'data-wf-switchwrap': '' },
                h('button', {
                  type: 'button',
                  'data-wf-sw': '',
                  'data-on': on ? '' : undefined,
                  'aria-label': pick(p),
                  'aria-pressed': on ? 'true' : 'false',
                  disabled: !state,
                  onClick: function () {
                    setParam(p.id, !on)
                  },
                })
              )
            )
          }
          const options = p.options || []
          const value = chosen[p.id] !== undefined ? chosen[p.id] : p.default
          return h(
            'div',
            { key: p.id, 'data-wf-param': '' },
            h('div', { 'data-wf-label': '', style: { padding: '0 2px 4px' } }, pick(p)),
            h(
              'div',
              { 'data-wf-seg': '', 'data-wf-flow': options.length > 3 ? '' : undefined },
              options.map(function (o) {
                return h(
                  'button',
                  {
                    key: o.value,
                    type: 'button',
                    'data-on': value === o.value ? '' : undefined,
                    title: lang === 'en' ? (o.hintEn || o.hint || '') : (o.hint || ''),
                    disabled: !state,
                    onClick: function () {
                      setParam(p.id, o.value)
                    },
                  },
                  pick(o)
                )
              })
            )
          )
        }),
        h('div', { 'data-wf-hint': '' }, t('settingsHint')),
        // 技能挂上了才提 —— 没挂上还写「模型会自己去查手册」就是骗人。
        state.skill && state.skills
          ? h(
              'div',
              { 'data-wf-hint': '', 'data-wf-skill': '' },
              t('skillHint') + ' ',
              h('code', null, state.skill.name)
            )
          : null
      )
    }

    /** 参数区：写作参数 + 力度 + 标点 + 检查项 + 试一段。只有选了某一档才出现。 */
    function Params(props) {
      const { t, state, save, mode } = props
      const deslop = state ? state.deslop : EMPTY_DESLOP
      const strengths = state && state.strengths && state.strengths.length
        ? state.strengths
        : [
            { id: 'light', label: '轻（只体检）', hint: '一个字都不改，只列出哪里像 AI' },
            { id: 'normal', label: '中（删空话）', hint: '删掉能安全去掉的，句式不动' },
            { id: 'max', label: '强（改句式）', hint: '连否定翻转、万能结尾一起处理' },
          ]
      const groups = state && state.rules && state.rules.length ? state.rules : []
      const bucket = deslop.rules[mode] || {}
      // 默认全开：服务端只在用户改过某几项时才会在这些桶里留 false。
      const isOn = function (id) {
        return bucket[id] !== false
      }
      const onCount = groups.filter(function (g) {
        return isOn(g.id)
      }).length

      const [draft, setDraft] = React.useState('')
      const [out, setOut] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [tryError, setTryError] = React.useState(null)
      const [hovered, setHovered] = React.useState(null)

      const runTry = React.useCallback(
        function () {
          const text = draft.trim()
          if (!text) {
            setTryError('empty')
            return
          }
          setBusy(true)
          setTryError(null)
          fetch('/api/wenfeng/preview', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ session: props.sessionId, text: text, mode: mode }),
          })
            .then(function (res) {
              return res.ok ? res.json() : Promise.reject(new Error('HTTP ' + res.status))
            })
            .then(function (data) {
              if (!data || data.ok === false) throw new Error('rejected')
              setOut(data)
            })
            .catch(function () {
              setTryError('failed')
            })
            .finally(function () {
              setBusy(false)
            })
        },
        [draft, mode, props.sessionId]
      )

      const setRule = function (id, on) {
        const next = {}
        for (const key of Object.keys(bucket)) next[key] = bucket[key]
        next[id] = on
        const patch = { strength: deslop.strength, punct: deslop.punct, rules: { office: {}, novel: {} } }
        patch.rules[mode] = next
        save({ deslop: patch })
      }

      const setAll = function (on) {
        const next = {}
        for (const g of groups) next[g.id] = on
        const patch = { strength: deslop.strength, punct: deslop.punct, rules: { office: {}, novel: {} } }
        patch.rules[mode] = next
        save({ deslop: patch })
      }

      const strengthHint = (function () {
        const found = strengths.find(function (s) {
          return s.id === deslop.strength
        })
        return found ? found.hint || '' : ''
      })()

      const strengthLabel = (function () {
        const found = strengths.find(function (s) {
          return s.id === deslop.strength
        })
        return found ? found.label || found.id : ''
      })()

      const ruleHint = hovered
        ? (hovered.hint || '')
        : ''

      return h(
        'div',
        { 'data-wf-params': '' },
        h(Collapsible, { title: t('params'), defaultOpen: true },
          h(Settings, { t: t, state: state, save: save, mode: mode })
        ),
        h(Collapsible, { title: t('strength'), summary: strengthLabel },
        h('div', { 'data-wf-label': '', style: { padding: '0 2px 5px' } }, t('strength')),
        h(
          'div',
          { 'data-wf-seg': '' },
          strengths.map(function (s) {
            return h(
              'button',
              {
                key: s.id,
                type: 'button',
                'data-on': deslop.strength === s.id ? '' : undefined,
                title: s.hint || '',
                disabled: !state,
                onClick: function () {
                  save({ deslop: { strength: s.id } })
                },
              },
              s.label || s.id
            )
          })
        ),
        h('div', { 'data-wf-hint': '', style: { paddingTop: '4px' } }, strengthHint),

        h(
          'div',
          { 'data-wf-row': '', style: { paddingTop: '8px' } },
          h('span', { 'data-wf-label': '' }, t('punct')),
          h(
            'span',
            { 'data-wf-switchwrap': '' },
            h('button', {
              type: 'button',
              'data-wf-sw': '',
              'data-on': deslop.punct ? '' : undefined,
              'aria-label': t('punct'),
              'aria-pressed': deslop.punct ? 'true' : 'false',
              disabled: !state,
              onClick: function () {
                save({ deslop: { punct: !deslop.punct } })
              },
            })
          )
        ),
        h('div', { 'data-wf-hint': '' }, t('punctHint'))
        ),
        h(Collapsible, { title: t('rules'), summary: onCount + '/' + groups.length },
        h(
          'div',
          { 'data-wf-sub': '' },
          h('span', null, t('rules')),
          h(
            'span',
            { 'data-wf-mini': '' },
            h('button', {
              type: 'button',
              disabled: !state || onCount === groups.length,
              onClick: function () {
                setAll(true)
              },
            }, t('rulesAll')),
            h('button', {
              type: 'button',
              disabled: !state || onCount === 0,
              onClick: function () {
                setAll(false)
              },
            }, t('rulesNone'))
          )
        ),
        h(
          'div',
          { 'data-wf-rules': '' },
          groups.map(function (g) {
            return h(
              'label',
              {
                key: g.id,
                'data-wf-check': '',
                'data-hard': g.hard ? '' : undefined,
                title: g.hint || '',
                onMouseEnter: function () {
                  setHovered(g)
                },
                onMouseLeave: function () {
                  setHovered(null)
                },
              },
              h('input', {
                type: 'checkbox',
                checked: isOn(g.id),
                disabled: !state,
                onChange: function (event) {
                  setRule(g.id, event.target.checked)
                },
              }),
              h('span', null, g.label || g.id)
            )
          })
        ),
        h('div', { 'data-wf-rulehint': '' }, ruleHint || t('rulesHint'))
        ),
        h(Collapsible, { title: t('tryTitle') },
        h(
          'div',
          { 'data-wf-try': '' },
          h('textarea', {
            'data-wf-textarea': '',
            value: draft,
            placeholder: t('tryPlaceholderHtml'),
            disabled: busy,
            onChange: function (event) {
              setDraft(event.target.value)
              setOut(null)
              setTryError(null)
            },
          }),
          h(
            'div',
            { 'data-wf-trybar': '' },
            h('button', {
              type: 'button',
              'data-primary': '',
              disabled: busy || !state,
              onClick: runTry,
            }, busy ? t('tryWait') : t('tryRun')),
            h('button', {
              type: 'button',
              disabled: busy,
              onClick: function () {
                setDraft('')
                setOut(null)
                setTryError(null)
              },
            }, t('tryClear')),
            h('span', { 'data-wf-grow': '' })
          ),
          tryError
            ? h('div', { 'data-wf-error': '' }, tryError === 'empty' ? t('tryEmpty') : t('previewFailed'))
            : null,
          out
            ? h(
                'div',
                null,
                h(
                  'div',
                  { 'data-wf-metrics': '' },
                  h('span', null, t('score') + ' ',
                    h('b', null, String(out.stats && out.stats.before ? out.stats.before.aiScore : '–')),
                    h('span', { 'data-wf-arrow': '' }, ' → '),
                    h('b', null, String(out.stats && out.stats.after ? out.stats.after.aiScore : '–'))
                  ),
                  h('span', { 'data-wf-grow': '', style: { flex: 1 } }),
                  h('span', null, out.stats && out.stats.changed ? t('changed') : t('unchanged'))
                ),
                h('div', { 'data-wf-out': '' }, out.text || '')
              )
            : null
        )
        )
      )
    }

    function Panel(props) {
      const { t, state, error, save, onClose, style, sessionId } = props
      const ref = React.useRef(null)

      React.useEffect(function () {
        function onPointerDown(event) {
          if (ref.current && ref.current.contains(event.target)) return
          if (event.target && event.target.closest && event.target.closest('[data-wenfeng]')) return
          onClose()
        }
        function onKey(event) {
          if (event.key === 'Escape') onClose()
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKey, true)
        return function () {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKey, true)
        }
      }, [onClose])

      const toolsOn = !state || state.tools !== false
      const askOn = !!state && state.ask === true
      const tone = state ? state.tone : 'off'
      const tones = state && state.tones && state.tones.length
        ? state.tones
        : [
            { id: 'off', label: t('off') },
            { id: 'office', label: '办公文档（去AI味）' },
            { id: 'novel', label: '小说（去AI味）' },
          ]
      const current = tones.find(function (o) {
        return o.id === tone
      })

      return h(
        'div',
        { 'data-wenfeng-panel': '', ref: ref, role: 'dialog', 'aria-label': t('title'), style: style },
        h('div', { 'data-wf-title': '' }, t('title')),
        h('div', { 'data-wf-body': '' },
        h('div', { 'data-wf-sep': '' }),
        h(
          'div',
          { 'data-wf-row': '' },
          h('span', { 'data-wf-label': '' }, t('tools')),
          h(
            'span',
            { 'data-wf-switchwrap': '' },
            h('span', { 'data-wf-state': '' }, toolsOn ? t('toolsOn') : t('toolsOff')),
            h('button', {
              type: 'button',
              'data-wf-sw': '',
              'data-on': toolsOn ? '' : undefined,
              'aria-label': t('tools'),
              'aria-pressed': toolsOn ? 'true' : 'false',
              disabled: !state,
              onClick: function () {
                save({ tools: !toolsOn })
              },
            })
          )
        ),
        h('div', { 'data-wf-hint': '' }, t('toolsHint')),
        h(
          'div',
          { 'data-wf-row': '' },
          h('span', { 'data-wf-label': '' }, t('ask')),
          h(
            'span',
            { 'data-wf-switchwrap': '' },
            h('span', { 'data-wf-state': '' }, askOn ? t('askOn') : t('askOff')),
            h('button', {
              type: 'button',
              'data-wf-sw': '',
              'data-wf-ask': '',
              'data-on': askOn ? '' : undefined,
              'aria-label': t('ask'),
              'aria-pressed': askOn ? 'true' : 'false',
              disabled: !state,
              onClick: function () {
                save({ ask: !askOn })
              },
            })
          )
        ),
        h('div', { 'data-wf-hint': '' }, t('askHint')),
        h('div', { 'data-wf-sep': '', style: { marginTop: '9px' } }),
        h(
          'div',
          { 'data-wf-block': '' },
          h('div', { 'data-wf-label': '', style: { paddingBottom: '6px' } }, t('tone')),
          h(
            'select',
            {
              'data-wf-select': '',
              value: tone,
              disabled: !state,
              'aria-label': t('tone'),
              onChange: function (event) {
                save({ tone: event.target.value })
              },
            },
            tones.map(function (option) {
              return h('option', { key: option.id, value: option.id }, option.label || option.labelEn || option.id)
            })
          ),
          h('div', { 'data-wf-hint': '', style: { paddingTop: '6px' } }, (current && current.hint) || t('toneHint'))
        ),
        tone !== 'off'
          ? h(
              'div',
              { 'data-wf-block': '' },
              h('div', { 'data-wf-sep': '', style: { margin: '4px -2px 6px' } }),
              h(Params, { t: t, state: state, save: save, mode: tone, sessionId: sessionId })
            )
          : null,
        error
          ? h('div', { 'data-wf-error': '' }, error === 'load' ? t('loadFailed') : t('saveFailed'))
          : !state
            ? h('div', { 'data-wf-hint': '', style: { paddingTop: '8px' } }, t('loading'))
            : null
        )
      )
    }

    const PANEL_WIDTH = 320

    function WenfengEntry(props) {
      const t = props.t
      const sessionId = props.sessionId
      const [open, setOpen] = React.useState(false)
      const [rect, setRect] = React.useState(null)
      const buttonRef = React.useRef(null)
      const { state, error, save } = useWenfengState(sessionId)

      const measure = React.useCallback(function () {
        const node = buttonRef.current
        if (!node) return
        const box = node.getBoundingClientRect()
        setRect({ left: box.left, top: box.top, bottom: box.bottom })
      }, [])

      React.useEffect(
        function () {
          if (!open) return
          measure()
          window.addEventListener('resize', measure)
          window.addEventListener('scroll', measure, true)
          return function () {
            window.removeEventListener('resize', measure)
            window.removeEventListener('scroll', measure, true)
          }
        },
        [open, measure]
      )

      const toggle = React.useCallback(function () {
        setOpen(function (prev) {
          return !prev
        })
      }, [])

      const close = React.useCallback(function () {
        setOpen(false)
      }, [])

      const active = state && (state.tone !== 'off' || state.tools === false || state.ask === true)

      const button = h(
        'button',
        {
          type: 'button',
          ref: buttonRef,
          'data-wenfeng-btn': '',
          'data-open': open ? '' : undefined,
          'data-active': active ? '' : undefined,
          'aria-haspopup': 'dialog',
          'aria-expanded': open ? 'true' : 'false',
          title: t('title'),
          onClick: toggle,
        },
        h(Glyph),
        h('span', null, t('title'))
      )

      let overlay = null
      if (open && rect && typeof document !== 'undefined') {
        const margin = 8
        const left = Math.max(margin, Math.min(rect.left, (window.innerWidth || 1024) - PANEL_WIDTH - margin))
        const style = {
          left: left + 'px',
          bottom: Math.max(margin, (window.innerHeight || 768) - rect.top + margin) + 'px',
        }
        overlay = ReactDOM.createPortal(
          h(Panel, { t: t, state: state, error: error, save: save, onClose: close, style: style, sessionId: sessionId }),
          document.body
        )
      }

      return h('span', { 'data-wenfeng': '' }, button, overlay)
    }

    function apply(ctx) {
      const disposers = []
      const locale = ctx && ctx.locale
      const slots = ctx && ctx.slots

      if (locale && typeof locale.register === 'function') {
        try {
          locale.register(NS, 'zh', ZH)
          locale.register(NS, 'en', EN)
        } catch (_) {
          /* 重复注册同一份文案会抛：说明已经有人注册过，直接用 */
        }
      }
      const t =
        locale && typeof locale.bind === 'function'
          ? locale.bind(NS)
          : function (key) {
              return ZH[key] || key
            }

      const cssDispose = ensureCss()
      disposers.push(cssDispose)

      if (slots && typeof slots.inject === 'function' && typeof slots.register === 'function') {
        // 对话框输入行左侧：会话级，每个会话一份自己的设置
        disposers.push(
          slots.inject('conversation.input.left', function () {
            return slots.register(
              {
                name: 'conversation.input.left',
                id: 'dsh-wenfeng-entry',
                order: 10,
                locale: NS,
                label: function () {
                  return t('title')
                },
              },
              function (props) {
                return h(WenfengEntry, Object.assign({}, props, { t: t }))
              }
            )
          })
        )
      }

      return function () {
        for (let i = disposers.length - 1; i >= 0; i--) {
          try {
            disposers[i]()
          } catch (_) {
            /* 单个清理失败不影响别的 */
          }
        }
      }
    }

    return { inject: ['slots', 'locale'], apply: apply }
  },
})
