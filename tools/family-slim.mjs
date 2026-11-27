// 按工具族统计「修复后 slim」的字节分布，找出剩余大头。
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

const SLIM_DESC_MAX = 100
const DROP = new Set(['description', 'title', 'examples', '$comment', 'markdownDescription'])
const NAMEMAP = new Set(['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'])
const DATA = new Set(['default', 'const', 'enum'])
const firstSentence = (t) => {
  const raw = String(t ?? '').trim(); if (!raw) return ''
  let h = raw
  const c = h.search(/[\n。！？]/); if (c >= 0) h = h.slice(0, c)
  const a = h.search(/\.(?=\s)|\.(?=[A-Z])/); if (a > 0) h = h.slice(0, a + 1)
  return h.trim()
}
const slimDesc = (d) => {
  if (typeof d !== 'string') return d
  const h = firstSentence(d)
  if (h.length <= SLIM_DESC_MAX) return h
  let cut = h.slice(0, SLIM_DESC_MAX)
  const sp = cut.lastIndexOf(' ')
  if (sp > SLIM_DESC_MAX * 0.6) cut = cut.slice(0, sp)
  return `${cut.trimEnd()}…`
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

function family(name) {
  if (name.startsWith('agent_teams_')) return 'agent_teams_*'
  if (name.startsWith('github_')) return 'github_*'
  if (name.startsWith('schedule_')) return 'schedule_*'
  if (name === 'wenfeng_tone') return 'wenfeng_tone'
  if (['read', 'write', 'edit', 'glob', 'grep', 'pwsh', 'web_fetch', 'web_search', 'read_page', 'read_image', 'modlens_read_image', 'video_search', 'weather', 'platform_search', 'multi_search', 'advanced_search', 'domain_search', 'research', 'cache_search', 'free_search_test', 'x_search'].includes(name)) return 'core-fs/web'
  if (['agent_teams_status'].includes(name)) return 'agent_teams_*'
  if (name.startsWith('univer_')) return 'univer_*'
  if (name.startsWith('office_')) return 'office_*'
  return 'other'
}

const buckets = new Map()
let total = 0
const perTool = []
for (const t of header.tools) {
  const nameBytes = JSON.stringify(t.name).length
  const descBytes = JSON.stringify(slimDesc(t.description)).length
  const paramBytes = JSON.stringify(newSlim(t.parameters ?? {})).length
  const all = JSON.stringify({ name: t.name, description: slimDesc(t.description), parameters: newSlim(t.parameters ?? {}) }).length
  total += all
  perTool.push({ name: t.name, all, nameBytes, descBytes, paramBytes })
  const f = family(t.name)
  const b = buckets.get(f) ?? { n: 0, bytes: 0 }
  b.n += 1; b.bytes += all
  buckets.set(f, b)
}

console.log(`slim total = ${total} bytes, ${header.tools.length} tools\n`)
console.log('family                     n     bytes      %')
for (const [f, b] of [...buckets].sort((a, b) => b[1].bytes - a[1].bytes)) {
  console.log(`  ${f.padEnd(22)} ${String(b.n).padStart(3)} ${String(b.bytes).padStart(9)} ${(b.bytes / total * 100).toFixed(1).padStart(6)}%`)
}

console.log('\ntop 12 tools (slim bytes):')
perTool.sort((a, b) => b.all - a.all)
for (const t of perTool.slice(0, 12)) {
  console.log(`  ${t.name.padEnd(30)} total=${String(t.all).padStart(5)} name=${String(t.nameBytes).padStart(4)} desc=${String(t.descBytes).padStart(4)} params=${String(t.paramBytes).padStart(5)}`)
}

const nameOnly = perTool.reduce((s, t) => s + t.nameBytes, 0)
const descOnly = perTool.reduce((s, t) => s + t.descBytes, 0)
const paramOnly = perTool.reduce((s, t) => s + t.paramBytes, 0)
console.log(`\n拆分：name≈${nameOnly}  desc≈${descOnly}  params≈${paramOnly}  合计≈${nameOnly + descOnly + paramOnly}`)
