// 공고문 PDF에서 임대조건 표 영역을 PNG로 잘라냄
// 헤드리스 브라우저(Edge·Chrome) + pdf.js(cdnjs). 브라우저는 임시 프로필로 띄우고 결과를 받으면 종료함
"use strict"

const fs = require("fs")
const os = require("os")
const path = require("path")
const http = require("http")
const { spawn } = require("child_process")

const PAGE = path.join(__dirname, "rent-render.html")

function findBrowser(configured) {
  const cands = [
    configured,
    process.env.HNA_BROWSER,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
    "/usr/bin/chromium",
  ].filter(Boolean)
  return cands.find((p) => fs.existsSync(p)) || null
}

/**
 * @returns {Promise<{page:number}|null>} 표를 찾아 저장하면 페이지 번호, 못 찾으면 null
 */
function renderRentImage(pdfPath, outPng, { browser, timeoutMs = 60000 } = {}) {
  const exe = findBrowser(browser)
  if (!exe) return Promise.reject(new Error("헤드리스 브라우저 없음"))
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "hna-browser-"))
  return new Promise((resolve, reject) => {
    let child = null
    let done = false
    const finish = (err, val) => {
      if (done) return
      done = true
      clearTimeout(timer)
      server.close()
      if (child && !child.killed) child.kill()
      setTimeout(() => fs.rmSync(profile, { recursive: true, force: true }), 1500)
      err ? reject(err) : resolve(val)
    }
    const server = http.createServer((req, res) => {
      if (req.method === "GET" && req.url.startsWith("/render.html")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
        return res.end(fs.readFileSync(PAGE))
      }
      if (req.method === "GET" && req.url.startsWith("/pdf")) {
        res.writeHead(200, { "content-type": "application/pdf" })
        return res.end(fs.readFileSync(pdfPath))
      }
      if (req.method === "POST" && req.url.startsWith("/result")) {
        const chunks = []
        req.on("data", (c) => chunks.push(c))
        req.on("end", () => {
          res.end("ok")
          const body = Buffer.concat(chunks).toString("utf8")
          if (body.startsWith("PAGE:")) {
            const nl = body.indexOf("\n")
            const page = parseInt(body.slice(5, nl), 10)
            fs.writeFileSync(outPng, Buffer.from(body.slice(nl + 1).replace(/^data:image\/png;base64,/, ""), "base64"))
            finish(null, { page })
          } else if (body === "NONE") finish(null, null)
          else finish(new Error(body.slice(0, 200)))
        })
        return
      }
      res.writeHead(404)
      res.end()
    })
    const timer = setTimeout(() => finish(new Error("렌더링 시간 초과")), timeoutMs)
    server.listen(0, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${server.address().port}/render.html#/pdf`
      const flags = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profile}`]
      if (process.platform === "linux") flags.push("--no-sandbox", "--disable-dev-shm-usage")
      child = spawn(exe, [...flags, url], {
        stdio: "ignore",
        windowsHide: true,
      })
      child.on("error", (e) => finish(e))
    })
  })
}

module.exports = { renderRentImage }

if (require.main === module) {
  const [pdf, out] = process.argv.slice(2)
  renderRentImage(pdf, out).then((r) => console.log(r ? `page ${r.page} → ${out}` : "표 없음"), (e) => {
    console.error(e.message)
    process.exitCode = 1
  })
}
