// ===== Sinh icon cho BinCare (không cần thư viện ngoài — chỉ dùng Node built-in) =====
// Chạy: node scripts/make-icon.cjs  → tạo build/icon.png + build/icon.ico
// Thiết kế: nền vuông bo góc màu navy + quả trứng xanh (chủ đề "tổ chim" 🪺)

const zlib = require('node:zlib')
const fs = require('node:fs')
const path = require('node:path')

const SIZE = 256

// ---------- Mã hóa PNG (8-bit RGBA) ----------

const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])))
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type: RGBA
  const raw = Buffer.alloc(height * (1 + width * 4))
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0 // filter: none
    rgba.copy(raw, y * (1 + width * 4) + 1, y * width * 4, (y + 1) * width * 4)
  }
  const idat = zlib.deflateSync(raw, { level: 9 })
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// ---------- Vẽ icon ----------

const px = Buffer.alloc(SIZE * SIZE * 4)

/** Alpha blend một pixel lên canvas. */
function setPx(x, y, r, g, b, a) {
  const i = (y * SIZE + x) * 4
  const srcA = a / 255
  const dstA = px[i + 3] / 255
  const outA = srcA + dstA * (1 - srcA)
  if (outA === 0) {
    px[i] = px[i + 1] = px[i + 2] = px[i + 3] = 0
    return
  }
  px[i] = Math.round((r * srcA + px[i] * dstA * (1 - srcA)) / outA)
  px[i + 1] = Math.round((g * srcA + px[i + 1] * dstA * (1 - srcA)) / outA)
  px[i + 2] = Math.round((b * srcA + px[i + 2] * dstA * (1 - srcA)) / outA)
  px[i + 3] = Math.round(outA * 255)
}

// Nền: vuông bo góc, gradient navy đậm dần xuống dưới
const RADIUS = 46
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const nx = x < RADIUS ? RADIUS - x : x > SIZE - 1 - RADIUS ? x - (SIZE - 1 - RADIUS) : 0
    const ny = y < RADIUS ? RADIUS - y : y > SIZE - 1 - RADIUS ? y - (SIZE - 1 - RADIUS) : 0
    if (Math.sqrt(nx * nx + ny * ny) > RADIUS) continue // ngoài bo góc → trong suốt
    const t = y / SIZE
    setPx(x, y, Math.round(20 + 8 * t), Math.round(26 + 10 * t), Math.round(48 + 18 * t), 255)
  }
}

// Quả trứng: ellipse màu xanh (tím dần về đáy)
const eggCX = 128
const eggCY = 134
const eggRX = 76
const eggRY = 94
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const dx = (x - eggCX) / eggRX
    const dy = (y - eggCY) / eggRY
    if (dx * dx + dy * dy <= 1) {
      const t = (y - (eggCY - eggRY)) / (2 * eggRY)
      setPx(x, y, Math.round(96 + 22 * t), Math.round(142 + 10 * t), Math.round(255 - 34 * t), 255)
    }
  }
}

// Điểm sáng phản chiếu trên trứng
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const dx = (x - 100) / 34
    const dy = (y - 98) / 46
    if (dx * dx + dy * dy <= 1) setPx(x, y, 255, 255, 255, 72)
  }
}

const png = encodePng(SIZE, SIZE, px)

// ---------- Ghi file ----------

const buildDir = path.join(__dirname, '..', 'build')
fs.mkdirSync(buildDir, { recursive: true })
fs.writeFileSync(path.join(buildDir, 'icon.png'), png)

// ICO chứa 1 entry PNG 256x256 (chuẩn icon Windows Vista+)
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0) // reserved
header.writeUInt16LE(1, 2) // type: icon
header.writeUInt16LE(1, 4) // count: 1
const entry = Buffer.alloc(16)
entry[0] = 0 // width 0 → 256
entry[1] = 0 // height 0 → 256
entry[2] = 0 // palette
entry[3] = 0 // reserved
entry.writeUInt16LE(1, 4) // planes
entry.writeUInt16LE(32, 6) // bits per pixel
entry.writeUInt32LE(png.length, 8) // size
entry.writeUInt32LE(22, 12) // offset (6 + 16)
fs.writeFileSync(path.join(buildDir, 'icon.ico'), Buffer.concat([header, entry, png]))

console.log(`Generated build/icon.png (${png.length} bytes) and build/icon.ico`)
