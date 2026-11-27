// 解 DSH 的 session.v4.jsonl.zstd（多帧 zstd）到明文 jsonl。
// 用法：node tools/zstd.mjs <src.zstd> <dst.jsonl>
import { readFileSync, writeFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'

const [src, dst] = process.argv.slice(2)
if (!src || !dst) {
  console.error('usage: node tools/zstd.mjs <src.zstd> <dst.jsonl>')
  process.exit(2)
}

const buf = readFileSync(src)
const MAGIC = [0x28, 0xb5, 0x2f, 0xfd]
const starts = []
for (let i = 0; i + 3 < buf.length; i++) {
  if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) starts.push(i)
}

const chunks = []
let ok = 0
let bad = 0
for (let k = 0; k < starts.length; k++) {
  const from = starts[k]
  const to = k + 1 < starts.length ? starts[k + 1] : buf.length
  try {
    chunks.push(zstdDecompressSync(buf.subarray(from, to)))
    ok++
  } catch {
    bad++
  }
}

const out = Buffer.concat(chunks)
writeFileSync(dst, out)
console.log(`frames=${starts.length} ok=${ok} bad=${bad} bytes=${out.length} -> ${dst}`)
