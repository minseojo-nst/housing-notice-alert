// report.html과 그 안에서 쓰는 cache/ 이미지만 골라 정적 사이트 폴더로 복사 (GitHub Pages용)
// 사용: node tools/build-site.js <출력 폴더>
"use strict"

const fs = require("fs")
const path = require("path")

const ROOT = path.join(__dirname, "..")
const out = path.resolve(process.argv[2] || path.join(ROOT, "site"))
const html = fs.readFileSync(path.join(ROOT, "report.html"), "utf8")

fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
fs.writeFileSync(path.join(out, "index.html"), html)
fs.writeFileSync(path.join(out, ".nojekyll"), "")

const refs = new Set([...html.matchAll(/(?:src|href)="(cache\/[^"#?]+\.(?:png|jpe?g|gif|webp))"/gi)].map((m) => m[1]))
let copied = 0
for (const rel of refs) {
  const src = path.join(ROOT, rel)
  if (!fs.existsSync(src)) {
    console.warn("없음:", rel)
    continue
  }
  const dst = path.join(out, rel)
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.copyFileSync(src, dst)
  copied++
}
console.log(`site → ${out} (index.html + 이미지 ${copied}개)`)
