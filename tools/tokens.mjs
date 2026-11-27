import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'

const file = process.argv[2]
const rl = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity })
let header = null
let sys = ''
const users = []
const asst = []
for await (const line of rl) {
  if (!line.trim()) continue
  let ev
  try { ev = JSON.parse(line) } catch { continue }
  if (ev.type === 'request/header') header = ev.data.header
  if (ev.type === 'system/message') {
    const c = ev.data?.content ?? ev.data
    sys = typeof c === 'string' ? c : JSON.stringify(c)
  }
  if (ev.type === 'user/message') users.push(typeof ev.data?.content === 'string' ? ev.data.content : JSON.stringify(ev.data))
  if (ev.type === 'assistant/message') asst.push(JSON.stringify(ev.data ?? {}))
}

// rough tokenizer: CJK ~1 token per char; ASCII ~1 token per 3.6 chars
function estTokens(s) {
  let cjk = 0
  let other = 0
  for (const ch of s) {
    const c = ch.codePointAt(0)
    if ((c >= 0x3000 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xffef)) cjk++
    else other++
  }
  return Math.round(cjk * 1.0 + other / 3.6)
}

const toolsStr = JSON.stringify(header.tools)
const userStr = users.join('\n')
const rows = [
  ['system prompt', sys],
  ['user messages', userStr],
  ['tool definitions', toolsStr],
]
console.log('component            chars     tokens   char%  token%')
let tc = 0
let tt = 0
const calc = rows.map(([n, s]) => {
  const c = s.length
  const t = estTokens(s)
  tc += c; tt += t
  return [n, c, t]
})
for (const [n, c, t] of calc) {
  console.log(`  ${n.padEnd(18)} ${String(c).padStart(7)} ${String(t).padStart(8)}   ${(c / tc * 100).toFixed(1).padStart(5)}% ${(t / tt * 100).toFixed(1).padStart(6)}%`)
}
console.log(`  ${'TOTAL'.padEnd(18)} ${String(tc).padStart(7)} ${String(tt).padStart(8)}`)

const cjkCount = (s) => { let n = 0; for (const ch of s) { const c = ch.codePointAt(0); if (c >= 0x3000 && c <= 0x9fff) n++ } return n }
console.log('\nsystem prompt: chars=' + sys.length + ' cjk=' + cjkCount(sys) + ` (${(cjkCount(sys) / sys.length * 100).toFixed(0)}% CJK)`)
console.log('tool defs    : chars=' + toolsStr.length + ' cjk=' + cjkCount(toolsStr) + ` (${(cjkCount(toolsStr) / toolsStr.length * 100).toFixed(0)}% CJK)`)
