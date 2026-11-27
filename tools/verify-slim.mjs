// 验证 slimSchema 修复：properties 里名叫 description 的参数必须保留。
// 用法：node tools/verify-slim.mjs %TEMP%\\wf-b6.jsonl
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

// 复制 lib() 里的新实现（保持同步，靠 test 兜底）
const SLIM_DESC_MAX = 100
const DROP_SCHEMA_KEYS = new Set(['description', 'title', 'examples', '$comment', 'markdownDescription'])
const NAME_MAP_KEYS = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'])
const DATA_KEYS = new Set(['default', 'const', 'enum'])
function firstSentence(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return ''
  let head = raw
  const cjk = head.search(/[\n。！？]/)
  if (cjk >= 0) head = head.slice(0, cjk)
  const ascii = head.search(/\.(?=\s)|\.(?=[A-Z])/)
  if (ascii > 0) head = head.slice(0, ascii + 1)
  return head.trim()
}
function slimDescription(d) {
  if (typeof d !== 'string') return d
  const head = firstSentence(d)
  if (head.length <= SLIM_DESC_MAX) return head
  let cut = head.slice(0, SLIM_DESC_MAX)
  const space = cut.lastIndexOf(' ')
  if (space > SLIM_DESC_MAX * 0.6) cut = cut.slice(0, space)
  return `${cut.trimEnd()}…`
}
function slimSchema(value) {
  if (Array.isArray(value)) return value.map(slimSchema)
  if (value === null || typeof value !== 'object') return value
  const out = {}
  for (const [key, inner] of Object.entries(value)) {
    if (DATA_KEYS.has(key)) { out[key] = inner; continue }
    if (NAME_MAP_KEYS.has(key) && inner !== null && typeof inner === 'object' && !Array.isArray(inner)) {
      const map = {}
      for (const [name, schema] of Object.entries(inner)) map[name] = slimSchema(schema)
      out[key] = map
      continue
    }
    if (DROP_SCHEMA_KEYS.has(key)) continue
    out[key] = slimSchema(inner)
  }
  return out
}

let bad = 0
let savedBytes = 0
function walk(node, path, tool, report) {
  if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${path}[${i}]`, tool, report))
  if (node === null || typeof node !== 'object') return
  // 检查 required 的每个名字是否在 properties 里有定义
  if (Array.isArray(node.required) && node.properties && typeof node.properties === 'object') {
    for (const name of node.required) {
      if (!(name in node.properties)) report.push(`${tool}: required "${name}" 没有定义 @ ${path}`)
    }
  }
  for (const [k, v] of Object.entries(node)) walk(v, `${path}.${k}`, tool, report)
}

for (const tool of header.tools) {
  const slim = slimSchema(tool.parameters ?? {})
  const orig = JSON.stringify(tool.parameters ?? {})
  savedBytes += orig.length - JSON.stringify(slim).length
  const report = []
  walk(slim, '$', tool.name, report)
  if (report.length) { bad++; console.log('BAD ' + report.join('\n    ')) }
}
console.log(`\ntools=${header.tools.length}  broken=${bad}  savedBytes=${savedBytes}`)

// 专门看几个受害者
for (const name of ['pwsh', 'create_skill', 'subagent', 'subagent_fork', 'workflow', 'wenfeng_tone']) {
  const t = header.tools.find((x) => x.name === name)
  if (!t) { console.log(`\n${name}: (not in this header)`); continue }
  const slim = slimSchema(t.parameters ?? {})
  const props = Object.keys(slim.properties ?? {})
  console.log(`\n${name}: props=[${props.join(',')}] required=[${(slim.required ?? []).join(',')}]`)
}
