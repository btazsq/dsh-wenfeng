// 对比 old slim / new slim / 原始 三种模式下 tools 的字节数与在输入里的占比。
// 用法：node tools/compare-slim.mjs <full-header.jsonl>
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'

const file = process.argv[2]
const rl = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity })
let header = null
for await (const line of rl) {
  if (!line.trim()) continue
  let ev
  try { ev = JSON.parse(line) } catch { continue }
  if (ev.type === 'request/header') { header = ev.data.header; break }
}
if (!header) { console.log('no header'); process.exit(1) }

const SLIM_DESC_MAX = 100
const DROP = new Set(['description', 'title', 'examples', '$comment', 'markdownDescription'])
const NAMEMAP = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'])
const DATA = new Set(['default', 'const', 'enum'])

const firstSentence = (text) => {
  const raw = String(text ?? '').trim()
  if (!raw) return ''
  let head = raw
  const cjk = head.search(/[\n。！？]/)
  if (cjk >= 0) head = head.slice(0, cjk)
  const ascii = head.search(/\.(?=\s)|\.(?=[A-Z])/)
  if (ascii > 0) head = head.slice(0, ascii + 1)
  return head.trim()
}
const slimDesc = (d) => {
  if (typeof d !== 'string') return d
  const head = firstSentence(d)
  if (head.length <= SLIM_DESC_MAX) return head
  let cut = head.slice(0, SLIM_DESC_MAX)
  const space = cut.lastIndexOf(' ')
  if (space > SLIM_DESC_MAX * 0.6) cut = cut.slice(0, space)
  return `${cut.trimEnd()}…`
}
function oldSlim(v) {
  if (Array.isArray(v)) return v.map(oldSlim)
  if (v === null || typeof v !== 'object') return v
  const out = {}
  for (const [k, inner] of Object.entries(v)) { if (DROP.has(k)) continue; out[k] = oldSlim(inner) }
  return out
}
function newSlim(v) {
  if (Array.isArray(v)) return v.map(newSlim)
  if (v === null || typeof v !== 'object') return v
  const out = {}
  for (const [k, inner] of Object.entries(v)) {
    if (DATA.has(k)) { out[k] = inner; continue }
    if (NAMEMAP.has(k) && inner && typeof inner === 'object' && !Array.isArray(inner)) {
      const m = {}
      for (const [n, s] of Object.entries(inner)) m[n] = newSlim(s)
      out[k] = m
      continue
    }
    if (DROP.has(k)) continue
    out[k] = newSlim(inner)
  }
  return out
}
// 极端方案：只留名字 + 40 字描述 + 空 object skeleton
function floorSlim(t) {
  return { name: t.name, description: slimDesc(t.description).slice(0, 40), parameters: { type: 'object', properties: {} } }
}

const variants = {
  '原始（完整）': (t) => ({ name: t.name, description: t.description, parameters: t.parameters }),
  '旧 slim（有 bug）': (t) => ({ name: t.name, description: slimDesc(t.description), parameters: oldSlim(t.parameters ?? {}) }),
  '新 slim（修复后）': (t) => ({ name: t.name, description: slimDesc(t.description), parameters: newSlim(t.parameters ?? {}) }),
  'floor 40字+空schema': floorSlim,
}

// 该会话真实输入（用来算占比）：base = 系统提示 + 用户消息，不含 tools
const BASE_CHARS = 43350 - 25728 // 17622（来自 tokens.mjs 的实测）

console.log('variant                  toolsBytes   tools%  (base=' + BASE_CHARS + ' chars)')
for (const [label, fn] of Object.entries(variants)) {
  const bytes = JSON.stringify(header.tools.map(fn)).length
  const pct = (bytes / (BASE_CHARS + bytes) * 100).toFixed(1)
  console.log(`  ${label.padEnd(22)} ${String(bytes).padStart(8)} ${pct.padStart(7)}%`)
}

// 顺带统计每个方案里 description 参数是否还在
console.log('\n检查 pwsh.properties.description 是否存活：')
for (const [label, fn] of Object.entries(variants)) {
  const t = header.tools.find((x) => x.name === 'pwsh')
  if (!t) { console.log(`  ${label}: 无 pwsh`); continue }
  const slim = fn(t)
  const has = slim.parameters?.properties ? 'description' in slim.parameters.properties : '(无 properties)'
  console.log(`  ${label.padEnd(22)} ${has}`)
}
