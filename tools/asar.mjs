// 从 app.asar 里取文件 / 列目录
// asar 头: [u32 4][u32 pickleSize][u32 headerStringSize][u32 jsonLen][json...] 然后 4 字节对齐后是数据段
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

const asarPath = process.env.ASAR || 'F:/AiHarness/DeepseekHarness/resources/app.asar'
const buf = readFileSync(asarPath)
const pickleSize = buf.readUInt32LE(4)
const jsonLen = buf.readUInt32LE(12)
const jsonStart = 16
const header = JSON.parse(buf.subarray(jsonStart, jsonStart + jsonLen).toString('utf8'))
const dataStart = 8 + pickleSize

function lookup(parts) {
  let node = header
  for (const part of parts) {
    if (!node.files || !node.files[part]) return null
    node = node.files[part]
  }
  return node
}

function readFile(node) {
  const start = dataStart + Number(node.offset)
  return buf.subarray(start, start + Number(node.size))
}

const args = process.argv.slice(2)
if (args[0] === '--list') {
  const node = lookup((args[1] ?? '').split('/').filter(Boolean))
  if (!node) { console.log('MISS'); process.exit(1) }
  for (const n of Object.keys(node.files ?? {})) {
    const child = node.files[n]
    console.log(child.files ? `[dir] ${n}` : `${child.size}\t${n}`)
  }
} else if (args[0] === '--grep') {
  const re = new RegExp(args[1])
  const prefix = (args[2] ?? '').split('/').filter(Boolean)
  const base = lookup(prefix)
  if (!base) { console.log('MISS'); process.exit(1) }
  const walk = (node, path) => {
    for (const [n, child] of Object.entries(node.files ?? {})) {
      const p = path + '/' + n
      if (child.files) { walk(child, p); continue }
      if (!n.endsWith('.js')) continue
      let txt
      try { txt = readFile(child).toString('utf8') } catch { continue }
      if (!re.test(txt)) continue
      txt.split('\n').forEach((l, i) => { if (re.test(l)) console.log(`${p}:${i + 1}: ${l.trim().slice(0, 300)}`) })
    }
  }
  walk(base, prefix.join('/'))
} else {
  for (const w of args) {
    const node = lookup(w.split('/').filter(Boolean))
    if (!node || !node.size) { console.log('MISS', w); continue }
    const content = readFile(node)
    const out = join('.dump', w.replace(/[:/\\]/g, '_'))
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, content)
    console.log('OK', w, content.length, '->', out)
  }
}
