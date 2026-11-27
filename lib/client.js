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
      tone: '文风优化器',
      toneHint: '鱼群拓扑：把手写的话往人的方向掰一点点',
      off: '默认（不加料）',
      loading: '读取中…',
      loadFailed: '读不到设置，面板暂时不可用',
      saveFailed: '没保存成功，已退回原来的值',
    }

    const EN = {
      title: 'Style',
      tools: 'Tool calls',
      toolsOn: 'On',
      toolsOff: 'Off',
      toolsHint: 'When off, only the wenfeng_tools_on tool remains; call it to bring every tool back',
      tone: 'Tone optimizer',
      toneHint: 'Fish school: nudges written text toward how a person talks',
      off: 'Default (plain)',
      loading: 'Loading…',
      loadFailed: 'Could not read settings; the panel is unavailable',
      saveFailed: 'Save failed; reverted to the previous value',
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
  width: 268px; padding: 10px;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.24));
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1, #fff));
  color: var(--dsw-alias-label-primary, #111827);
  box-shadow: 0 12px 32px rgba(0,0,0,.18), 0 2px 6px rgba(0,0,0,.08);
  font-size: 12px; line-height: 1.5;
  font-family: inherit;
  backdrop-filter: saturate(1.1) blur(8px);
}
[data-wenfeng-panel] [data-wf-title] {
  font-size: 11px; font-weight: 600; letter-spacing: .02em;
  color: var(--dsw-alias-label-secondary, #6b7280);
  padding: 1px 2px 8px;
}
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
              setState({ tools: data.tools !== false, tone: data.tone || 'off', tones: Array.isArray(data.tones) ? data.tones : [] })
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
            return prev ? Object.assign({}, prev, patch) : prev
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
              setState({ tools: data.tools !== false, tone: data.tone || 'off', tones: Array.isArray(data.tones) ? data.tones : [] })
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

    function Panel(props) {
      const { t, state, error, save, onClose, style } = props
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
      const tone = state ? state.tone : 'off'
      const tones = state && state.tones && state.tones.length
        ? state.tones
        : [
            { id: 'off', label: t('off'), labelEn: t('off') },
            { id: 'fish-tone', label: '鱼群拓扑（人味）', labelEn: 'Fish school (human-ish)' },
          ]

      return h(
        'div',
        { 'data-wenfeng-panel': '', ref: ref, role: 'dialog', 'aria-label': t('title'), style: style },
        h('div', { 'data-wf-title': '' }, t('title')),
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
          h('div', { 'data-wf-hint': '', style: { paddingTop: '6px' } }, t('toneHint'))
        ),
        error
          ? h('div', { 'data-wf-error': '' }, error === 'load' ? t('loadFailed') : t('saveFailed'))
          : !state
            ? h('div', { 'data-wf-hint': '', style: { paddingTop: '8px' } }, t('loading'))
            : null
      )
    }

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

      const toggle = React.useCallback(
        function () {
          setOpen(function (prev) {
            return !prev
          })
        },
        []
      )

      const close = React.useCallback(function () {
        setOpen(false)
      }, [])

      const active = state && (state.tone !== 'off' || state.tools === false)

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
        const left = Math.max(margin, Math.min(rect.left, (window.innerWidth || 1024) - 268 - margin))
        const style = {
          left: left + 'px',
          bottom: Math.max(margin, (window.innerHeight || 768) - rect.top + margin) + 'px',
        }
        overlay = ReactDOM.createPortal(
          h(Panel, { t: t, state: state, error: error, save: save, onClose: close, style: style }),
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
