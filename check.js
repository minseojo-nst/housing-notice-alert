#!/usr/bin/env node
// LH·SH·서울시 청년안심주택 공공주택 모집 공고 수집 + 개인 알림(Windows 토스트)
// 사이트에는 청년·신혼·일반 공고를 모두 싣고, 토스트는 notify.personalIncludeRegex에 맞는 공고만 띄움
// 사용: node check.js [--dry-run] [--test-toast]
//   --dry-run    조회·필터·보강 결과 출력 + report.html 갱신, 알림·상태 저장 안 함
//   --test-toast 알림 표시 시험 1건
"use strict"

const fs = require("fs")
const os = require("os")
const path = require("path")
const { execFileSync } = require("child_process")
const { searchNotices, getNoticeDetail } = require("./vendor/sh-notice-search")
const { renderRentImage } = require("./tools/rent-image")

const ROOT = __dirname
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8"))
// GitHub Actions 등에서: HNA_STATE_PATH=data/state.json, HNA_NO_TOAST=1
const STATE_PATH = path.resolve(ROOT, process.env.HNA_STATE_PATH || "state.json")
const NO_TOAST = process.env.HNA_NO_TOAST === "1"
const REPORT_PATH = path.join(ROOT, "report.html")
const LOG_PATH = path.join(ROOT, "logs", "check.log")
const CACHE_DIR = path.join(ROOT, "cache")
const TOAST_PS1 = path.join(ROOT, "toast.ps1")
const fileUrl = (p) => "file:///" + p.replace(/\\/g, "/")
const REPORT_URL = fileUrl(REPORT_PATH)
const UA = { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }
const SOURCES = ["LH", "SH", "청년안심"]

const args = new Set(process.argv.slice(2))
const DRY_RUN = args.has("--dry-run")

// ---------- 공통 ----------
function todayKst() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date())
}
function normDate(s) {
  if (!s) return null
  const m = String(s).match(/(\d{4})[.\-/]?(\d{2})[.\-/]?(\d{2})/)
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}
function iso(y, m, d) {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
}
function daysBetween(a, b) {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`
  if (DRY_RUN) return process.stdout.write(line)
  if (process.env.CI) process.stdout.write(line)
  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true })
  try {
    if (fs.statSync(LOG_PATH).size > 1024 * 1024) fs.renameSync(LOG_PATH, LOG_PATH + ".1")
  } catch {}
  fs.appendFileSync(LOG_PATH, line)
}
function esc(s) {
  return String(s ?? "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c])
}
function stripHtml(s) {
  return String(s || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&[A-Za-z]+;/g, " ")
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/\n\s*/g, "\n")
    .trim()
}
const safeId = (id) => id.replace(/[^A-Za-z0-9_-]/g, "_")
const pyeong = (m2) => (m2 / 3.3058).toFixed(1)
function ddayLabel(deadline, today) {
  if (!deadline) return ""
  const d = daysBetween(today, deadline)
  if (d < 0) return "마감"
  if (d === 0) return "오늘 마감"
  return `D-${d}`
}
async function getText(url, init = {}) {
  const r = await fetch(url, { ...init, headers: { ...UA, ...(init.headers || {}) }, signal: AbortSignal.timeout(30000) })
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`)
  return r.text()
}
async function download(url, file) {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return file
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(60000) })
  if (!r.ok) throw new Error(`HTTP ${r.status} ${url}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()))
  return file
}

// ---------- 날짜 구간 추출 (본문 「접수기간 : 2026.11.24.(화) ~ 12.07.(월)」 형태) ----------
const PERIOD_KEY = /(접수\s*기간|신청\s*기간|청약\s*신청|청약\s*접수|모집\s*신청일|신청\s*접수|접수\s*일정|신청\s*일정)/g
const DATE_RE = /(?:(\d{4}|[‘'’`]\s?\d{2})\s*(?:[./-]|년)\s*)?(\d{1,2})\s*(?:[./-]|월)\s*(\d{1,2})(?!\d)\s*(?:일)?/g
function parsePeriod(text, refDate) {
  if (!text || !refDate) return null
  PERIOD_KEY.lastIndex = 0
  let k
  while ((k = PERIOD_KEY.exec(text))) {
    const win = text.slice(k.index + k[0].length, k.index + k[0].length + 100)
    const dates = []
    DATE_RE.lastIndex = 0
    let m
    while ((m = DATE_RE.exec(win)) && dates.length < 2) {
      if (dates.length === 0 && m.index > 45) break
      const mo = +m[2]
      const d = +m[3]
      if (mo < 1 || mo > 12 || d < 1 || d > 31) continue
      let y = m[1] ? m[1].replace(/\D/g, "") : null
      if (y && y.length === 2) y = "20" + y
      dates.push({ y: y ? +y : null, mo, d, start: m.index, end: m.index + m[0].length })
    }
    if (!dates.length) continue
    const refY = +refDate.slice(0, 4)
    const s = dates[0]
    s.y = s.y || refY
    let start = iso(s.y, s.mo, s.d)
    if (daysBetween(refDate, start) < -200) start = iso(s.y + 1, s.mo, s.d)
    let end = start
    const e = dates[1]
    if (e && /~|∼|〜|부터/.test(win.slice(s.end, e.start))) {
      end = iso(e.y || s.y, e.mo, e.d)
      if (end < start) end = iso((e.y || s.y) + 1, e.mo, e.d)
    }
    const gapRef = daysBetween(refDate, start)
    if (gapRef < -60 || gapRef > 150 || daysBetween(start, end) > 150) continue
    return { start, end }
  }
  return null
}

// ---------- 공고문 PDF에서 임대조건 표 원문 발췌 ----------
function pdfRentSnippet(pdfPath) {
  const head = fs.readFileSync(pdfPath).subarray(0, 5).toString("latin1")
  if (head !== "%PDF-") return null
  const exe = fs.existsSync(CONFIG.enrich.pdftotext) ? CONFIG.enrich.pdftotext : "pdftotext"
  const out = execFileSync(exe, ["-layout", "-enc", "UTF-8", "-l", "20", pdfPath, "-"], {
    windowsHide: true,
    maxBuffer: 50 * 1024 * 1024,
    timeout: 60000,
    stdio: ["ignore", "pipe", "ignore"],
  }).toString("utf8")
  const lines = out.split(/\r?\n/)
  // 「임대보증금 및 월임대료」「임대조건」 제목 줄을 우선, 보증보험·최우선변제 같은 주의 문단은 배제
  let best = null
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (!/보증금|임대\s*조건/.test(l)) continue
    if (/보증보험|최우선|소액임차인|사고|전환하거나|전환하는|확인\s*가능/.test(l)) continue
    const look = lines.slice(i, i + 25).join("\n")
    if ((look.match(/\d{1,3}(?:,\d{3})+/g) || []).length < 3) continue
    let score = 0
    if (/임대\s*조건|월\s*임대료|임대료|월세/.test(l)) score += 3
    if (/^\s*(■|□|▣|●|\d+[.)]|[가-하][.)]|\(\d+\))/.test(l) || l.trim().length < 30) score += 2
    if (/보증금/.test(l) && /임대료/.test(look)) score += 1
    if (!best || score > best.score) best = { i, score }
  }
  if (!best) return null
  const s = Math.max(0, best.i - 4)
  const e = Math.min(lines.length, best.i + 55)
  return lines
    .slice(s, e)
    .map((l) => l.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
}
// LH는 목록 API에 접수 시작일이 없어 공고문 앞쪽 글에서 「청약신청 일정 12.1(화) ~ 12.3(목)」 같은 구간을 찾음
function pdfPeriod(pdfPath, refDate) {
  try {
    const exe = fs.existsSync(CONFIG.enrich.pdftotext) ? CONFIG.enrich.pdftotext : "pdftotext"
    const text = execFileSync(exe, ["-enc", "UTF-8", "-l", "8", pdfPath, "-"], { windowsHide: true, maxBuffer: 50 * 1024 * 1024, timeout: 60000, stdio: ["ignore", "pipe", "ignore"] })
      .toString("utf8")
      .replace(/\s+/g, " ")
    return parsePeriod(text, refDate)
  } catch {
    return null
  }
}
async function attachRentSnippet(detail, pdfUrl, dir, refDate) {
  if (!pdfUrl) return
  try {
    const pdf = await download(pdfUrl, path.join(dir, "notice.pdf"))
    detail.rentSnippet = pdfRentSnippet(pdf)
    if (refDate) detail.pdfPeriod = pdfPeriod(pdf, refDate)
    await attachRentImage(detail, pdf)
  } catch (e) {
    log(`공고문 발췌 실패 ${pdfUrl}: ${e.message}`)
  }
}
// 캐시 폴더가 비어 있는 환경(GitHub Actions 새 실행 등)에서 평면도·표 이미지를 다시 만듦
async function ensureAssets(it) {
  const d = it.detail
  for (const fp of d.floorplans || []) {
    const file = path.join(ROOT, fp.file)
    if (fs.existsSync(file)) continue
    const sn = (fp.file.match(/fp-(\d+)\./) || [])[1]
    const url = fp.url || (sn ? `https://apply.lh.or.kr/lhapply/lhFile.do?fileid=${sn}` : null)
    if (url) await download(url, file).catch((e) => log(`평면도 재다운로드 실패 ${it.id}: ${e.message}`))
  }
  const pdfUrl = d.noticePdf || it.socoPdf
  const pdf = path.join(CACHE_DIR, safeId(it.id), "notice.pdf")
  if (it.source === "LH" && d.pdfPeriod === undefined && pdfUrl) {
    await download(pdfUrl, pdf).then(() => (d.pdfPeriod = pdfPeriod(pdf, it.posted)), (e) => log(`공고문 재다운로드 실패 ${it.id}: ${e.message}`))
  }
  const needImage = d.rentImage === undefined || (d.rentImage && !fs.existsSync(path.join(ROOT, d.rentImage)))
  if (!needImage || !pdfUrl) return
  try {
    await download(pdfUrl, pdf)
    await attachRentImage(d, pdf)
  } catch (e) {
    log(`공고문 재다운로드 실패 ${it.id}: ${e.message}`)
  }
}

// 임대조건 표를 공고문 원본 모양 그대로 PNG로 잘라 둠 (헤드리스 브라우저 + pdf.js)
async function attachRentImage(detail, pdfPath) {
  const out = path.join(path.dirname(pdfPath), "rent.png")
  try {
    const r = await renderRentImage(pdfPath, out, { browser: CONFIG.enrich.browser })
    detail.rentImage = r ? path.relative(ROOT, out).replace(/\\/g, "/") : null
    detail.rentPage = r ? r.page : null
  } catch (e) {
    detail.rentImage = null
    log(`임대조건 표 이미지 실패 ${pdfPath}: ${e.message}`)
  }
}

// ---------- 필터 ----------
// 수집 대상: 모집 공고 중 고령자·장애인·영구임대 등 사내 독자와 무관한 공고와 매입·매각·상가 공고 제외
function collectOk(text) {
  return !CONFIG.filter.exclude.some((k) => text.includes(k))
}
// 개인 알림 대상 (미혼 청년: 청년 매입임대·청년안심주택)
function personalOk(it) {
  return it.source === "청년안심" || CONFIG.notify.personalIncludeRegex.some((re) => new RegExp(re).test(it.title))
}

// 대상(청년·신혼·일반)과 주택 유형 분류 — 페이지 필터용
const KINDS = [
  ["청년안심주택", /청년\s*안심\s*주택/],
  ["신혼희망타운", /신혼\s*희망/],
  ["매입임대", /매입\s*임대/],
  ["전세임대", /전세\s*임대|든든\s*전세/],
  ["행복주택", /행복\s*주택/],
  ["장기전세", /장기\s*전세|미리내/],
  ["공공분양", /분양/],
  ["국민·공공임대", /국민\s*임대|통합\s*공공|공공\s*임대/],
  ["장기안심주택", /장기\s*안심/],
  ["사회주택", /사회\s*주택/],
]
function classify(it) {
  const rows = ((it.detail && it.detail.rows) || []).map((r) => r.label).join(" ")
  const text = `${it.title} ${it.meta || ""} ${rows}`
  const kind = it.source === "청년안심" ? "청년안심주택" : (KINDS.find(([, re]) => re.test(it.title + " " + (it.meta || ""))) || ["기타"])[0]
  const aud = new Set()
  if (it.source === "청년안심" || /청년|대학생|사회초년|창업지원|기숙사/.test(text)) aud.add("청년")
  if (/신혼|신생아|예비부부|혼인/.test(text)) aud.add("신혼")
  // 청년안심주택(역세권 청년주택)과 행복주택은 청년·신혼부부 공급이 기본
  if (it.source === "청년안심" || (kind === "행복주택" && !rows)) ["청년", "신혼"].forEach((a) => aud.add(a))
  const general = /일반|분양|국민\s*임대|장기\s*전세|통합\s*공공|장기\s*안심|사회\s*주택|든든|미리내|공공\s*임대/.test(text)
  if ((it.source !== "청년안심" && general) || !aud.size) aud.add("일반")
  it.kind = kind
  it.aud = ["청년", "신혼", "일반"].filter((a) => aud.has(a))
}
function lhRegionOk(item) {
  const c = CONFIG.lh
  const region = item.cnp_cd_nm || ""
  if (c.regions.includes(region)) return true
  if (region !== "전국") return false
  const hq = (item.pan_nm || "").match(/\[([^\]]*지역본부)\]/)
  if (!hq) return true
  return c.nationwideTitleRegions.some((r) => hq[1].includes(r))
}

// ---------- 수집: LH ----------
async function fetchLh() {
  const c = CONFIG.lh
  const base = c.proxyBaseUrl.replace(/\/$/, "")
  const byId = new Map()
  for (const status of c.statuses) {
    const url = new URL(base + "/v1/lh-notice/search")
    url.searchParams.set("panSs", status)
    url.searchParams.set("pageSize", "500")
    const body = JSON.parse(await getText(url, { headers: { accept: "application/json" } }))
    for (const it of body.items || []) if (it.pan_id) byId.set(it.pan_id, it)
  }
  const out = []
  for (const it of byId.values()) {
    if (!c.upperTypes.includes(it.upp_ais_tp_cd)) continue
    if (!lhRegionOk(it)) continue
    if (!collectOk(`${it.pan_nm} ${it.ais_tp_cd_nm || ""}`)) continue
    out.push({
      id: "LH:" + it.pan_id,
      source: "LH",
      title: it.pan_nm,
      url: it.detail_url,
      meta: [it.cnp_cd_nm, it.ais_tp_cd_nm, it.pan_ss].filter(Boolean).join(" · "),
      region: (((it.pan_nm || "").match(/\[([^\]]*(?:지역본부|경기북부|경기남부))\]/) || [])[1] || it.cnp_cd_nm || "").replace(/지역본부|특별시|광역시|도$/g, "").trim() || null,
      posted: normDate(it.raw && it.raw.PAN_NT_ST_DT) || normDate(it.pan_dt),
      deadline: normDate(it.clsg_dt),
      lhStatus: it.pan_ss,
    })
  }
  return out
}

async function enrichLh(item) {
  const html = await getText(item.url)
  const detail = { rows: [], floorplans: [], files: [] }
  for (const t of html.match(/<table[\s\S]*?<\/table>/g) || []) {
    if (!/임대보증금|전용면적/.test(t)) continue
    for (const r of t.match(/<tr[\s\S]*?<\/tr>/g) || []) {
      const cells = (r.match(/<t[hd][\s>][\s\S]*?<\/t[hd]>/g) || []).map((c) => stripHtml(c).replace(/\s+/g, " "))
      if (cells.length < 3) continue
      const area = parseFloat(cells[1])
      if (!Number.isFinite(area)) continue
      detail.rows.push({ label: cells[0], area, units: parseInt(cells[2].replace(/\D/g, ""), 10) || null })
    }
  }
  detail.youthRows = detail.rows.filter((r) => /청년/.test(r.label) && !/자립준비/.test(r.label))

  detail.files = [...html.matchAll(/fileDownLoad\('(\d+)'\);">([^<]+)/g)].map((m) => ({
    name: m[2].trim(),
    url: `https://apply.lh.or.kr/lhapply/lhFile.do?fileid=${m[1]}`,
  }))
  const pdfs = detail.files.filter((f) => /\.pdf$/i.test(f.name))
  const isPamphlet = (f) => /팸플릿|팜플렛|팜플릿|팸플렛/.test(f.name)
  detail.noticePdf = (pdfs.find((f) => /공고/.test(f.name) && !isPamphlet(f)) || pdfs.find((f) => !isPamphlet(f)) || {}).url || null
  detail.pamphlets = pdfs.filter(isPamphlet)

  const dir = path.join(CACHE_DIR, safeId(item.id))
  const fm = html.match(/^\s*var wrtancFloorplan = JSON\.parse\('([\s\S]*?)'\);/m)
  if (fm) {
    let plans = []
    try {
      plans = JSON.parse(fm[1]).flat()
    } catch {}
    const want = [...new Set([...detail.youthRows, ...detail.rows].map((r) => r.label))]
    const seenSn = new Set()
    plans.sort((a, b) => want.indexOf(a.htyNna) - want.indexOf(b.htyNna))
    for (const p of plans) {
      if (!want.includes(p.htyNna) || !p.cmnAhflSn || seenSn.has(p.cmnAhflSn)) continue
      if (detail.floorplans.length >= CONFIG.enrich.maxFloorplansPerNotice) break
      seenSn.add(p.cmnAhflSn)
      const ext = (path.extname(p.cmnPhyAhflNm || "") || ".jpg").toLowerCase()
      try {
        const file = await download(`https://apply.lh.or.kr/lhapply/lhFile.do?fileid=${p.cmnAhflSn}`, path.join(dir, `fp-${p.cmnAhflSn}${ext}`))
        detail.floorplans.push({ label: p.htyNna, file: path.relative(ROOT, file).replace(/\\/g, "/"), url: `https://apply.lh.or.kr/lhapply/lhFile.do?fileid=${p.cmnAhflSn}` })
      } catch (e) {
        log(`평면도 실패 ${item.id}: ${e.message}`)
      }
    }
  }
  await attachRentSnippet(detail, detail.noticePdf, dir, item.posted)
  return detail
}

// ---------- 수집: SH ----------
async function fetchSh() {
  const c = CONFIG.sh
  const today = todayKst()
  const out = []
  for (const category of c.categories) {
    for (let page = 1; page <= c.maxPages; page++) {
      const r = await searchNotices({ category, page, limit: 10, timeoutMs: 30000 })
      let stop = r.items.length === 0
      for (const it of r.items) {
        if (it.registered_date && daysBetween(it.registered_date, today) > c.lookbackDays) {
          stop = true
          continue
        }
        if (it.status !== "open") continue // 모집 공고만 (발표·결과·안내 제외)
        if (!collectOk(it.title)) continue
        out.push({
          id: "SH:" + it.seq,
          source: "SH",
          title: it.title,
          url: it.detail_url,
          meta: [it.category_name, it.department].filter(Boolean).join(" · "),
          posted: it.registered_date,
          deadline: null,
          shSeq: it.seq,
          shCategory: category,
        })
      }
      if (stop) break
      await sleep(700)
    }
  }
  return out
}

const SUMMARY_KEYS = /(공급\s*호수|모집\s*호수|공급\s*세대|모집\s*세대|소재지|주택\s*위치|위치\s*:|신청\s*자격|임대\s*조건)/
function summaryLines(text) {
  return text
    .split(/\n|(?=■)|(?=- )|(?=○)/)
    .map((s) => s.replace(/^[■○\-\s]+/, "").trim())
    .filter((s) => SUMMARY_KEYS.test(s.slice(0, 12)))
    .map((s) => (s.length > 110 ? s.slice(0, 110) + "…" : s))
    .slice(0, 4)
}

async function enrichSh(item) {
  const d = await getNoticeDetail({ seq: item.shSeq, category: item.shCategory, timeoutMs: 30000 })
  const text = d.notice.content_text || ""
  return {
    period: parsePeriod(text, item.posted),
    summary: summaryLines(text),
    files: (d.notice.attachments || []).map((a) => ({ name: a.filename, url: a.preview_url })).filter((f) => f.url),
  }
}

// ---------- 수집: 서울시 청년안심주택 (soco.seoul.go.kr) ----------
const SOCO = "https://soco.seoul.go.kr"
async function fetchSoco() {
  const c = CONFIG.soco
  if (!c.enabled) return []
  const today = todayKst()
  const out = []
  for (let page = 1; page <= c.maxPages; page++) {
    const body = new URLSearchParams({ bbsId: "BMSR00015", pageIndex: String(page), searchAdresGu: "", searchCondition: "", searchKeyword: "", optn2: "", optn5: "" })
    const j = JSON.parse(
      await getText(SOCO + "/youth/pgm/home/yohome/bbsListJson.json", {
        method: "POST",
        body,
        headers: { "content-type": "application/x-www-form-urlencoded; charset=UTF-8", accept: "application/json" },
      }),
    )
    const list = j.resultList || []
    let stop = list.length === 0
    for (const x of list) {
      const posted = normDate(x.optn1)
      if (posted && daysBetween(posted, today) > c.lookbackDays) {
        stop = true
        continue
      }
      if (!collectOk(x.nttSj || "")) continue
      if (/당첨|발표|결과|계약\s*안내/.test(x.nttSj || "")) continue
      // 청약 기간이 짧아(3~5일) 청약신청일이 10일 넘게 지난 공고는 상세 보강 없이 제외
      if (x.optn4 && daysBetween(normDate(x.optn4), today) > 10) continue
      const contentText = stripHtml(x.content)
      out.push({
        id: "SOCO:" + x.boardId,
        source: "청년안심",
        title: x.nttSj,
        url: `${SOCO}/youth/bbs/BMSR00015/view.do?boardId=${x.boardId}&menuNo=400008`,
        meta: ["청년안심주택", x.optn5 === "1" ? "최초모집" : x.optn5 === "2" ? "추가모집" : null, x.optn3].filter(Boolean).join(" · "),
        posted,
        deadline: null,
        applyStart: normDate(x.optn4),
        socoContent: contentText,
        socoPdf: x.atchFileId ? `${SOCO}/coHouse/cmmn/file/fileDown.do?atchFileId=${x.atchFileId}&fileSn=1` : null,
      })
    }
    if (stop) break
    await sleep(700)
  }
  return out
}

async function enrichSoco(item) {
  const detail = {
    period: parsePeriod(item.socoContent, item.posted),
    summary: summaryLines(item.socoContent),
    files: item.socoPdf ? [{ name: "모집공고문 PDF", url: item.socoPdf }] : [],
    noticePdf: item.socoPdf,
  }
  const site = item.socoContent.match(/청약신청\s*페이지\s*:\s*(https?:\/\/\S+)/)
  if (site) detail.applySite = site[1]
  await attachRentSnippet(detail, item.socoPdf, path.join(CACHE_DIR, safeId(item.id)))
  return detail
}

const ENRICH = { LH: enrichLh, SH: enrichSh, 청년안심: enrichSoco }

// ---------- 상태 ----------
function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"))
  } catch {
    return null
  }
}
function saveState(state) {
  const tmp = STATE_PATH + ".tmp"
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true })
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2))
  fs.renameSync(tmp, STATE_PATH)
}

// ---------- 알림 ----------
function showToast({ header, title, body, attribution, launch, image, tag }) {
  const actions = [
    launch ? `<action content="공고 열기" activationType="protocol" arguments="${esc(launch)}"/>` : "",
    `<action content="전체 목록" activationType="protocol" arguments="${esc(REPORT_URL)}"/>`,
  ].join("")
  const xml = `<toast activationType="protocol" launch="${esc(launch || REPORT_URL)}" duration="long">
<visual><binding template="ToastGeneric">
<text>${esc(header)}</text>
<text>${esc(title)}</text>
${body ? `<text>${esc(body)}</text>` : ""}
${image ? `<image src="${esc(fileUrl(path.join(ROOT, image)))}"/>` : ""}
${attribution ? `<text placement="attribution">${esc(attribution)}</text>` : ""}
</binding></visual>
<actions>${actions}</actions>
</toast>`
  if (DRY_RUN || NO_TOAST) {
    if (DRY_RUN) console.log(`[toast] ${header} | ${title} | ${body || ""} | ${attribution || ""} | ${image || ""}`)
    return
  }
  const tmp = path.join(os.tmpdir(), `housing-toast-${process.pid}-${tag || Date.now()}.xml`)
  fs.writeFileSync(tmp, xml, "utf8")
  try {
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", TOAST_PS1, "-XmlPath", tmp], {
      windowsHide: true,
      stdio: "pipe",
      timeout: 30000,
    })
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

function supplyLine(it) {
  const d = it.detail || {}
  if (d.youthRows && d.youthRows.length) {
    return d.youthRows
      .slice(0, 2)
      .map((r) => `${r.label} ${r.area}㎡(${pyeong(r.area)}평)${r.units ? ` ${r.units}세대` : ""}`)
      .join(" · ")
  }
  return (d.summary && d.summary[0]) || ""
}
function scheduleLine(it, today) {
  const parts = []
  if (it.applyStart && it.applyStart > today) parts.push(`접수 ${it.applyStart.slice(5).replace("-", "/")}부터`)
  if (it.deadline) parts.push(`마감 ${it.deadline.slice(5).replace("-", "/")} (${ddayLabel(it.deadline, today)})`)
  else if (it.posted) parts.push(`게시 ${it.posted}`)
  return parts.join(" · ")
}

// ---------- 보고서 (report.js) ----------
const { writeReport: renderReport } = require("./report")
function writeReport(items, newIds, today, errors) {
  renderReport(REPORT_PATH, items, newIds, today, errors, new Date().toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }))
}

// ---------- 실행 ----------
async function main() {
  if (args.has("--test-toast")) {
    showToast({
      header: "청년 주택 공고 알림 시험",
      title: "이 알림이 보이면 설정 완료",
      body: "16형(청년) 16.19㎡(4.9평) 30세대",
      image: fs.existsSync(path.join(CACHE_DIR, "LH_2015122300021145", "fp-26401697.jpg")) ? "cache/LH_2015122300021145/fp-26401697.jpg" : null,
      attribution: "LH청약플러스 열기",
      launch: "https://apply.lh.or.kr/lhapply/apply/wt/wrtanc/selectWrtancList.do?mi=1026",
      tag: "test",
    })
    return
  }

  const today = todayKst()
  const prev = loadState()
  const state = prev || { seen: {}, reminded: {}, failStreak: {} }
  state.details = state.details || {}
  // 이전 버전 상태(LH·SH만 있던 때) 호환: 기록이 있으면 LH·SH는 초기화된 것으로 봄
  state.initialized = state.initialized || (prev ? { LH: true, SH: true } : {})

  const errors = []
  const results = []
  const okSources = new Set()
  for (const [name, fn] of [["LH", fetchLh], ["SH", fetchSh], ["청년안심", fetchSoco]]) {
    try {
      const got = await fn()
      results.push(...got)
      okSources.add(name)
      state.failStreak[name] = 0
      log(`${name} 목록 ${got.length}건`)
    } catch (e) {
      errors.push(`${name}: ${e.message}`)
      state.failStreak[name] = (state.failStreak[name] || 0) + 1
      log(`${name} 실패(${state.failStreak[name]}회 연속): ${e.stack || e.message}`)
      if (state.failStreak[name] === 3) showToast({ header: `${name} 공고 조회 3회 연속 실패`, title: e.message.slice(0, 120), attribution: "logs\\check.log 확인", tag: "err" })
    }
  }

  // 상세 보강 (공고당 1회, 결과는 state.details에 보관)
  for (const it of results) {
    // noYouthSupply: 청년 전용으로 모으던 때 주택형 표만 보고 건너뛴 공고 → 다시 보강
    if (!state.details[it.id] || state.details[it.id].noYouthSupply) {
      try {
        state.details[it.id] = { ...(await ENRICH[it.source](it)), at: today }
        await sleep(400)
      } catch (e) {
        log(`상세 보강 실패 ${it.id}: ${e.message}`)
      }
    }
    it.detail = state.details[it.id] || null
    if (it.detail) await ensureAssets(it)
    if (it.detail && it.detail.period) {
      it.applyStart = it.applyStart || it.detail.period.start
      if (!it.deadline && it.detail.period.end) it.deadline = it.detail.period.end
    }
    // LH: 마감일은 API 값이 기준, 시작일은 공고문에서 찾은 날이 게시일~마감일 사이일 때만 씀
    if (it.source === "LH" && it.deadline) {
      const p = it.detail && it.detail.pdfPeriod
      const ok = p && p.start <= it.deadline && (!it.posted || p.start >= it.posted)
      it.applyStart = ok ? p.start : it.lhStatus === "접수중" ? it.posted : null
      it.startUnknown = !it.applyStart
    }
  }
  const items = results.filter((it) => !(it.deadline && it.deadline < today))
  items.forEach(classify)
  // 수집 범위를 바꾼 뒤 처음 실행하면 새로 잡힌 공고는 「새 공고」 표시·알림 없이 기록만 함
  const SCOPE = 2
  const scopeChanged = state.scope !== SCOPE
  state.scope = SCOPE

  const newItems = items.filter((it) => !state.seen[it.id])
  const newIds = new Set(newItems.map((it) => it.id))
  for (const it of newItems) state.seen[it.id] = { title: it.title, url: it.url, firstSeen: today }

  // 출처별 첫 수집은 조용히 기록만 하고 요약 알림 1회
  const seeding = SOURCES.filter((s) => okSources.has(s) && !state.initialized[s])
  const fresh = newItems.filter((it) => !seeding.includes(it.source) && !scopeChanged)
  const toNotify = fresh.filter(personalOk)
  for (const s of seeding) state.initialized[s] = true

  // 접수 시작·마감 임박 알림
  const reminders = []
  for (const it of items) {
    if (newIds.has(it.id) || !personalOk(it)) continue
    const done = state.reminded[it.id] || []
    const push = (key, label) => {
      if (done.includes(key)) return
      reminders.push({ it, label })
      done.push(key)
      state.reminded[it.id] = done
    }
    if (it.deadline) {
      const d = daysBetween(today, it.deadline)
      if (CONFIG.notify.reminderDaysBeforeDeadline.includes(d) && !done.includes(d)) push("end-" + d, d === 0 ? "오늘 마감" : `마감 D-${d}`)
    }
    if (CONFIG.notify.remindOnApplyStart && it.applyStart === today && it.applyStart !== it.posted) push("start-0", "오늘 접수 시작")
  }

  // 「새 공고」 표시는 첫 수집(시딩)분 제외
  writeReport(items, new Set(fresh.map((it) => it.id)), today, errors)

  for (const s of seeding) {
    const n = items.filter((x) => x.source === s && personalOk(x)).length
    showToast({ header: `${s} 공고 알림 시작`, title: `현재 모집 중 ${n}건`, body: "이후 새 공고만 알림", tag: "seed-" + s })
  }
  const max = CONFIG.notify.maxIndividualToasts
  if (toNotify.length > max) {
    showToast({
      header: `새 청년 주택 모집 공고 ${toNotify.length}건`,
      title: toNotify.slice(0, 3).map((x) => `[${x.source}] ${x.title}`).join("\n"),
      attribution: "전체 목록에서 확인",
      tag: "bulk",
    })
  } else {
    toNotify.forEach((it, i) =>
      showToast({
        header: `새 ${it.source} 청년 모집 공고`,
        title: it.title,
        body: supplyLine(it),
        attribution: scheduleLine(it, today),
        image: it.detail && it.detail.floorplans && it.detail.floorplans[0] ? it.detail.floorplans[0].file : null,
        launch: it.url,
        tag: "n" + i,
      }),
    )
  }
  reminders.forEach(({ it, label }, i) =>
    showToast({ header: `${label} · ${it.source} 청년 공고`, title: it.title, body: supplyLine(it), attribution: scheduleLine(it, today), launch: it.url, tag: "r" + i }),
  )

  // 180일 지난 기록·캐시 정리
  for (const [id, v] of Object.entries(state.seen)) {
    if (daysBetween(v.firstSeen, today) > 180) {
      delete state.seen[id]
      delete state.reminded[id]
      delete state.details[id]
      fs.rmSync(path.join(CACHE_DIR, safeId(id)), { recursive: true, force: true })
    }
  }
  for (const [id, v] of Object.entries(state.details)) {
    if (!state.seen[id] && daysBetween(v.at || today, today) > 30) delete state.details[id]
  }
  // 상세 기록이 없는 캐시 폴더(만료된 공고 등) 정리
  if (!DRY_RUN && fs.existsSync(CACHE_DIR)) {
    const keep = new Set(Object.keys(state.details).map(safeId))
    for (const dir of fs.readdirSync(CACHE_DIR)) if (!keep.has(dir)) fs.rmSync(path.join(CACHE_DIR, dir), { recursive: true, force: true })
  }
  state.lastRun = new Date().toISOString()

  log(`완료: 모집 ${items.length} · 신규 ${newItems.length}(알림 ${toNotify.length}) · 일정 알림 ${reminders.length}${seeding.length ? " · 첫 수집 " + seeding.join(",") : ""}${errors.length ? " · 오류 " + errors.length : ""}`)
  if (DRY_RUN) {
    for (const it of items) console.log(`${newIds.has(it.id) ? "NEW" : "   "} ${personalOk(it) ? "★" : " "} ${it.source} [${it.kind}/${it.aud.join(",")}] ${scheduleLine(it, today)} | ${it.title} | ${supplyLine(it)}${it.detail && it.detail.rentSnippet ? " | 임대조건 발췌O" : ""}`)
    return
  }
  saveState(state)
  // PC 실행일 때만: GitHub 예약 실행이 빠졌으면 사이트 갱신을 대신 요청
  if (!process.env.CI) {
    try {
      require("./tools/kick-ci").kickCi(CONFIG.ci, log)
    } catch (e) {
      log(`사이트 갱신 요청 실패: ${String(e.message).split("\n")[0]}`)
    }
  }
}

if (require.main === module) {
  main().catch((e) => {
    log("치명적 오류: " + (e.stack || e.message))
    process.exitCode = 1
  })
}
module.exports = { pdfRentSnippet, parsePeriod }
