// report.html 생성 — 청년 주택 모집 공고 (접수 일정표 + 역 표지형 목록)
"use strict"

const fs = require("fs")

const esc = (s) => String(s ?? "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c])
const days = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000)
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10)
const md = (d) => `${+d.slice(5, 7)}.${+d.slice(8, 10)}`
const pyeong = (m2) => (m2 / 3.3058).toFixed(1)
const WEEK = ["일", "월", "화", "수", "목", "금", "토"]
const dow = (d) => new Date(d + "T00:00:00Z").getUTCDay()

// 수도권 전철 노선 색 (표지 원에만 사용)
const LINES = {
  "1": "#0052A4", "2": "#00A84D", "3": "#EF7C1C", "4": "#00A5DE", "5": "#996CAC", "6": "#CD7C2F", "7": "#747F00", "8": "#E6186C", "9": "#BDB092",
  신림: "#6789CA", 경의중앙: "#77C4A3", 공항: "#0090D2", 수인분당: "#FABE00", 신분당: "#D4003B", 우이신설: "#B0CE18", 경춘: "#0C8E72", 서해: "#8FC31F", GTX: "#9A6292",
}
const LINE_SHORT = { 신림: "신림", 경의중앙: "경의", 공항: "공항", 수인분당: "수인", 신분당: "신분", 우이신설: "우이", 경춘: "경춘", 서해: "서해", GTX: "GTX" }

function lineBadges(text) {
  const out = []
  const add = (k) => { if (LINES[k] && !out.includes(k)) out.push(k) }
  for (const m of String(text).matchAll(/(\d)\s*호선/g)) add(m[1])
  for (const m of String(text).matchAll(/(신림|경의중앙|공항|수인분당|신분당|우이신설|경춘|서해|GTX)[-A-Z]*\s*선?/g)) add(m[1])
  return out
}

// 제목·본문에서 표지에 쓸 정보 추출
function describe(it) {
  const d = it.detail || {}
  const loc = (d.summary || []).find((s) => /위치|소재지/.test(s)) || ""
  const supply = (d.summary || []).find((s) => /공급\s*호수|모집\s*호수|공급\s*세대/.test(s)) || ""
  const gu = (loc.match(/([가-힣]+구)\s+[가-힣]+동/) || it.title.match(/\(([가-힣]+구)\)/) || [])[1] || null
  const dong = (loc.match(/[가-힣]+구\s+([가-힣0-9]+동)/) || [])[1] || null
  const tenure = (it.title.match(/\[(민간임대|공공임대)\]/) || [])[1] || null
  const round = (it.title.match(/(최초|추가)\s*모집/) || [])[1] || null
  const type = it.source === "청년안심" || /청년\s*안심/.test(it.title) ? "안심" : "매입"

  if (type === "안심") {
    const t = it.title.replace(/\[[^\]]+\]\s*/g, "").replace(/(최초|추가)?\s*모집\s*공고.*$/, "").trim()
    const st = t.match(/^(.+?역)\s+(.+)$/)
    return {
      type,
      sign: st ? st[1] : null,
      name: st ? st[2] : t,
      lines: lineBadges(loc + " " + it.title),
      facts: [gu && dong ? `${gu} ${dong}` : gu, tenure, round ? `${round}모집` : null].filter(Boolean),
      supply: supply.replace(/^공급\s*호수\s*:\s*/, ""),
    }
  }
  const op = (it.title.match(/운영기관\s*:\s*([^)]+)\)/) || [])[1]
  let name = it.title
    .replace(/\(운영기관[^)]*\)/, "")
    .replace(/\[([^\]]+)\]\s*/g, (m, g) => (/청년형|토지/.test(g) ? g + " " : ""))
    .replace(/\([가-힣]+구\)/, "")
    .replace(/\s*\((?:입주자모집공고일|\d{2,4}[.\s\d]*\)).*$/, "")
    .replace(/\s*(?:예비)?\s*입주자\s*모집.*$|\s*모집\s*공고.*$/, "")
    .trim()
  return {
    type,
    sign: gu || it.region || (it.source === "LH" ? "LH" : null),
    name: name || it.title,
    lines: [],
    facts: [it.source === "SH" ? "SH" : it.source, op ? `운영 ${op.trim()}` : null].filter(Boolean),
    supply: supply.replace(/^공급\s*호수\s*:\s*/, ""),
  }
}

function windowOf(it) {
  const p = it.detail && it.detail.period
  const start = it.applyStart || (p && p.start) || null
  const end = it.deadline || (p && p.end) || null
  if (!start && !end) return null
  return { start: start || end, end: end || start, startUnknown: !!it.startUnknown }
}

function phase(it, today) {
  const w = windowOf(it)
  if (!w) return { key: "unknown", text: "일정은 공고문에 있어요" }
  if (w.startUnknown) {
    const n = days(today, w.end)
    return { key: n <= 3 ? "closing" : "soon", text: n === 0 ? "오늘 마감, 시작일은 공고문 확인" : `${n}일 뒤 마감, 시작일은 공고문 확인` }
  }
  if (w.start > today) {
    const n = days(today, w.start)
    return { key: "soon", text: n === 1 ? "내일 접수 시작" : `${n}일 뒤 접수 시작` }
  }
  const n = days(today, w.end)
  if (n === 0) return { key: "last", text: "오늘 접수 마감" }
  if (n <= 3) return { key: "closing", text: `${n}일 뒤 마감` }
  return { key: "open", text: `접수 중, ${n}일 남음` }
}

const AUD_LABEL = { 청년: "청년", 신혼: "신혼·신생아", 일반: "일반" }
const AUD_KEY = { 청년: "y", 신혼: "f", 일반: "g" }
const KIND_ORDER = ["청년안심주택", "매입임대", "전세임대", "행복주택", "신혼희망타운", "장기전세", "국민·공공임대", "공공분양", "장기안심주택", "사회주택", "기타"]

function badge(k) {
  const label = LINE_SHORT[k] || k
  return `<span class="ln${label.length > 1 ? " wide" : ""}" style="--c:${LINES[k]}" title="${esc(k)}${/^\d$/.test(k) ? "호선" : "선"}">${esc(label)}</span>`
}

function signHtml(info) {
  if (info.type === "안심") {
    return `<div class="sign">${info.lines.map(badge).join("")}${info.sign ? `<span class="stn">${esc(info.sign)}</span>` : ""}</div>`
  }
  return `<div class="sign">${info.sign ? `<span class="gu">${esc(info.sign)}</span>` : ""}</div>`
}

// ---------- 접수 일정표 ----------
function timeline(entries, today) {
  const rows = entries.filter((e) => e.win && e.win.end >= today)
  if (!rows.length) return ""
  const maxEnd = rows.reduce((m, e) => (e.win.end > m ? e.win.end : m), today)
  const span = Math.min(Math.max(days(today, maxEnd) + 2, 14), 28)
  const end = addDays(today, span - 1)
  const head = []
  for (let i = 0; i < span; i++) {
    const d = addDays(today, i)
    const w = dow(d)
    head.push(`<span class="day${w === 0 || w === 6 ? " we" : ""}${i === 0 ? " today" : ""}" style="grid-column:${i + 2}"><b>${+d.slice(8, 10)}</b><i>${i === 0 ? "오늘" : WEEK[w]}</i></span>`)
  }
  const bars = rows
    .map((e, r) => {
      const s = e.win.start < today ? today : e.win.start
      const f = e.win.end > end ? end : e.win.end
      const c0 = days(today, s) + 2
      const c1 = days(today, f) + 3
      const clipped = e.win.start < today
      const cols = c1 - c0
      const text = cols >= 3 ? `${md(e.win.start)}–${md(e.win.end)}` : f === today ? "오늘" : `${+f.slice(8, 10)}일`
      return `<a class="tl-label" href="#${e.anchor}" style="grid-row:${r + 2}">${e.info.lines.slice(0, 2).map(badge).join("")}<span>${esc(e.short)}</span></a>
<a class="bar p-${e.ph.key}${clipped ? " clipped" : ""}${cols < 3 ? " short" : ""}${e.win.startUnknown ? " nostart" : ""}" href="#${e.anchor}" style="grid-row:${r + 2};grid-column:${c0}/${c1};--i:${r}" title="${esc(e.short)} 접수 ${md(e.win.start)}~${md(e.win.end)}"><span>${text}</span></a>`
    })
    .join("\n")
  return `<section class="tl-wrap" aria-labelledby="tl-h">
<h2 id="tl-h" class="sec">접수 일정</h2>
<div class="tl-scroll"><div class="tl" style="--n:${span};grid-template-rows:auto repeat(${rows.length},2.25rem)">
<span class="corner"></span>${head.join("")}
<span class="todayline" style="grid-column:2;grid-row:2/${rows.length + 2}"></span>
${bars}
</div></div>
<p class="legend"><span class="k open"></span>접수 중 <span class="k soon"></span>접수 예정 <span class="k last"></span>3일 안에 마감</p>
</section>`
}

// ---------- 공고 한 건 ----------
function entry(e, isNew) {
  const { it, info, win, ph } = e
  const d = it.detail || {}
  const rowsAll = (d.rows || []).filter((r) => r.area > 0 && !/^\s*(합\s*계|소\s*계|계)\s*$/.test(r.label))
  const rows =
    rowsAll
      .slice(0, 8)
      .map((r) => `<li><b>${esc(r.label)}</b> ${r.area}㎡, ${pyeong(r.area)}평${r.units ? `, ${r.units}세대` : ""}</li>`)
      .join("") + (rowsAll.length > 8 ? `<li class="more">외 ${rowsAll.length - 8}개 주택형은 공고 원문에서 확인하세요</li>` : "")
  const fps = (d.floorplans || [])
    .map((f) => `<a class="fp" href="${esc(f.file)}" target="_blank"><img src="${esc(f.file)}" alt="${esc(f.label)} 평면도" loading="lazy"><span>${esc(f.label)}</span></a>`)
    .join("")
  const actions = [
    `<a class="act main" href="${esc(it.url)}" target="_blank" rel="noopener">공고 원문 열기</a>`,
    d.applySite ? `<a class="act" href="${esc(d.applySite)}" target="_blank" rel="noopener">청약 신청 페이지</a>` : "",
    d.noticePdf ? `<a class="act" href="${esc(d.noticePdf)}" target="_blank" rel="noopener">공고문 PDF</a>` : "",
    ...(it.source === "SH" ? (d.files || []).slice(0, 1).map((f) => `<a class="act" href="${esc(f.url)}" target="_blank" rel="noopener">공고문 보기</a>`) : []),
    ...(d.pamphlets || []).slice(0, 1).map((p) => `<a class="act" href="${esc(p.url)}" target="_blank" rel="noopener">팸플릿</a>`),
  ].join("")
  const pageLink = d.noticePdf && d.rentPage ? `<a href="${esc(d.noticePdf)}#page=${d.rentPage}" target="_blank" rel="noopener">공고문 ${d.rentPage}쪽</a>` : `공고문`
  const rent = d.rentImage
    ? `<details class="rent"><summary>보증금과 월세 표 보기</summary><figure class="rent-fig"><a href="${esc(d.rentImage)}" target="_blank"><img src="${esc(d.rentImage)}" alt="${esc(info.name)} 임대조건 표" loading="lazy"></a><figcaption>${pageLink}의 표를 그대로 잘라 왔어요. 금액 단위는 표 머리글을 확인하세요. 누르면 크게 볼 수 있어요.</figcaption></figure></details>`
    : d.rentSnippet
      ? `<details class="rent"><summary>보증금과 월세 표 보기</summary><p class="hint">공고문 표를 글자로 옮겼어요. 칸이 어긋나 보이면 공고문 PDF를 확인하세요.</p><pre>${esc(d.rentSnippet)}</pre></details>`
      : ""
  // 접수 예정이면 시작일, 접수 중이면 마감일을 크게
  let when
  if (!win) when = `<div class="when"><span class="range"><span class="to">${it.posted ? `${md(it.posted)} 게시` : ""}</span></span></div>`
  else if (ph.key === "soon" && !win.startUnknown)
    when = `<div class="when"><span class="range"><b>${md(win.start)}<small>시작</small></b>${win.end !== win.start ? `<span class="to">${md(win.end)}까지</span>` : ""}</span><span class="ph">${esc(ph.text)}</span></div>`
  else
    when = `<div class="when"><span class="range"><b>${md(win.end)}<small>마감</small></b>${win.end !== win.start ? `<span class="to">${md(win.start)}부터 접수</span>` : ""}</span><span class="ph">${esc(ph.text)}</span></div>`
  return `<article class="entry p-${ph.key}" id="${e.anchor}" data-aud="${esc((it.aud || []).join(" "))}" data-kind="${esc(it.kind || "기타")}">
${when}
<div class="body">
${signHtml(info)}
<h3>${esc(info.name)}${isNew ? ' <span class="new">새 공고</span>' : ""}</h3>
<p class="facts"><span class="kind">${esc(it.kind || "기타")}</span>${(it.aud || []).map((a) => `<span class="aud a-${AUD_KEY[a]}">${AUD_LABEL[a]}</span>`).join("")}${info.facts.map((f) => `<span>${esc(f)}</span>`).join("")}</p>
${info.supply ? `<p class="supply">${esc(info.supply)}</p>` : ""}
${rows ? `<ul class="types">${rows}</ul>` : ""}
${fps ? `<div class="fps">${fps}</div>` : ""}
${rent}
<div class="acts">${actions}</div>
</div>
</article>`
}

function nextRun(now) {
  const kst = new Date(now.getTime() + 9 * 3600000)
  const hm = kst.getUTCHours() * 60 + kst.getUTCMinutes()
  const slot = [527, 737, 1067].find((t) => t > hm)
  return slot ? `${String(Math.floor(slot / 60)).padStart(2, "0")}:${String(slot % 60).padStart(2, "0")}` : "내일 08:47"
}

function writeReport(file, items, newIds, today, errors, updatedAt) {
  const entries = items.map((it) => {
    const info = describe(it)
    const win = windowOf(it)
    return { it, info, win, ph: phase(it, today), anchor: "n-" + it.id.replace(/[^A-Za-z0-9]/g, "-"), short: info.name.length > 14 ? info.name.slice(0, 13) + "…" : info.name }
  })
  const dated = entries.filter((e) => e.win).sort((a, b) => (a.win.start > today ? a.win.start : a.win.end).localeCompare(b.win.start > today ? b.win.start : b.win.end) || a.win.end.localeCompare(b.win.end))
  const undated = entries.filter((e) => !e.win).sort((a, b) => (b.it.posted || "").localeCompare(a.it.posted || ""))
  const audCnt = (a) => entries.filter((e) => (e.it.aud || []).includes(a)).length
  const kinds = KIND_ORDER.map((k) => [k, entries.filter((e) => (e.it.kind || "기타") === k).length]).filter(([, n]) => n)
  const nOpen = entries.filter((e) => ["open", "closing", "last"].includes(e.ph.key)).length
  const nSoon = entries.filter((e) => e.ph.key === "soon").length

  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>공공주택 모집 공고</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+KR:wght@400;500;700&display=swap" rel="stylesheet">
<style>
:root{--paper:#F5F6F4;--sheet:#FFFFFF;--ink:#1E2A33;--sub:#5B6770;--rule:#D9DDDA;--blue:#2449B8;--blue-soft:#E4EAF8;--red:#C8372D;--amber:#A0700B;--amber-soft:#F6EBD3;--fp:#FFFFFF;--on:#FFFFFF;--rose:#A23B6B;--rose-soft:#F6E3EC}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--paper:#161B1F;--sheet:#1D2328;--ink:#E6EAEC;--sub:#9AA6AE;--rule:#323B42;--blue:#8EA8F2;--blue-soft:#24304A;--red:#F08A80;--amber:#E2B65A;--amber-soft:#3A3120;--fp:#F2F2F2;--on:#14181C;--rose:#EB9BC0;--rose-soft:#3D2632}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:400 16px/1.6 "IBM Plex Sans KR",system-ui,"Malgun Gothic","Apple SD Gothic Neo",sans-serif;font-variant-numeric:tabular-nums}
a{color:inherit}
:focus-visible{outline:2px solid var(--blue);outline-offset:2px;border-radius:4px}
.page{max-width:56rem;margin:0 auto;padding:2.5rem 1rem 4rem}
/* 머리 */
.mast h1{font-size:2rem;line-height:1.2;font-weight:700;letter-spacing:-.02em;margin:0}
.mast p{color:var(--sub);margin:.5rem 0 0;max-width:38rem}
.now{display:flex;flex-wrap:wrap;gap:1.5rem;margin:1.5rem 0 0;font-size:.95rem}
.now b{font-size:1.5rem;font-weight:700;margin-right:.3rem}
.now .soon b{color:var(--amber)}
.filters{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center;margin:.75rem 0 0}
.now + .filters{margin-top:1.75rem}
.flabel{font-size:.85rem;color:var(--sub);width:2.25rem}
.fhint{font-size:.82rem;color:var(--sub);margin:.75rem 0 0;max-width:40rem}
.filters button{font:inherit;font-size:.9rem;padding:.35rem .9rem;border-radius:2rem;border:1px solid var(--rule);background:transparent;color:var(--ink);cursor:pointer}
.filters button[aria-pressed=true]{background:var(--ink);border-color:var(--ink);color:var(--paper)}
.sec{font-size:1.05rem;font-weight:700;margin:0 0 .9rem}
.err{color:var(--red);font-size:.9rem}
/* 접수 일정표 */
.tl-wrap{margin:2.5rem 0 0;background:var(--sheet);border-radius:14px;padding:1.25rem 1.25rem 1rem}
.tl-scroll{overflow-x:auto;margin:0 -.25rem;padding:0 .25rem .25rem}
.tl{display:grid;grid-template-columns:minmax(9.5rem,12rem) repeat(var(--n),minmax(1.9rem,1fr));column-gap:0;row-gap:.35rem;position:relative;min-width:calc(10rem + var(--n)*1.9rem)}
.corner{grid-column:1;grid-row:1}
.day{grid-row:1;display:flex;flex-direction:column;align-items:center;font-size:.8rem;color:var(--sub);padding-bottom:.4rem}
.day b{font-weight:500;color:var(--ink)}.day i{font-style:normal;font-size:.7rem}
.day.we b{color:var(--sub)}
.day.today b,.day.today i{color:var(--blue);font-weight:700}
.todayline{border-left:2px solid var(--blue);justify-self:center;width:0;opacity:.35;pointer-events:none}
.tl-label{grid-column:1;display:flex;align-items:center;gap:.25rem;font-size:.85rem;text-decoration:none;white-space:nowrap;overflow:hidden;padding-right:.5rem}
.tl-label span:last-child{overflow:hidden;text-overflow:ellipsis}
.bar{align-self:center;height:1.6rem;border-radius:.8rem;display:flex;align-items:center;padding:0 .55rem;font-size:.75rem;font-weight:500;text-decoration:none;white-space:nowrap;overflow:hidden;z-index:1;min-width:1.6rem;transform-origin:left center}
.bar.p-open{background:var(--blue);color:var(--on)}
.bar.p-closing,.bar.p-last{background:var(--red);color:var(--on)}
.bar.p-soon{background:var(--amber-soft);color:var(--amber);box-shadow:inset 0 0 0 1.5px var(--amber)}
.bar.clipped{border-top-left-radius:0;border-bottom-left-radius:0}
.bar.short{padding:0 .2rem;justify-content:center;font-size:.7rem;letter-spacing:-.02em}
.bar.nostart{border-top-left-radius:.2rem;border-bottom-left-radius:.2rem}
.legend{display:flex;align-items:center;gap:.4rem;flex-wrap:wrap;color:var(--sub);font-size:.8rem;margin:.75rem 0 0}
.legend .k{display:inline-block;width:1.1rem;height:.6rem;border-radius:.3rem;margin-left:.6rem}
.legend .k:first-child{margin-left:0}
.k.open{background:var(--blue)}.k.soon{background:var(--amber-soft);box-shadow:inset 0 0 0 1.5px var(--amber)}.k.last{background:var(--red)}
@media (prefers-reduced-motion:no-preference){.bar{animation:grow .5s cubic-bezier(.2,.7,.2,1) both;animation-delay:calc(min(var(--i),8)*50ms + 100ms)}@keyframes grow{from{transform:scaleX(0);opacity:0}to{transform:none;opacity:1}}}
/* 역 표지 */
.sign{display:flex;align-items:center;gap:.3rem;min-height:1.6rem}
.ln{display:inline-grid;place-items:center;width:1.45rem;height:1.45rem;border-radius:50%;background:var(--c);color:#fff;font-size:.78rem;font-weight:700;flex:0 0 auto;line-height:1}
.ln.wide{width:auto;padding:0 .45rem;border-radius:.75rem;font-size:.7rem}
.tl-label .ln{width:1.2rem;height:1.2rem;font-size:.68rem}.tl-label .ln.wide{width:auto}
.stn{font-weight:700;font-size:1rem;margin-left:.2rem;letter-spacing:-.01em}
.gu{font-weight:700;font-size:.9rem;border:1.5px solid var(--ink);border-radius:.35rem;padding:0 .45rem}
/* 목록 */
.list{margin:3rem 0 0}
.entry{display:grid;grid-template-columns:8.5rem 1fr;gap:1.5rem;padding:1.75rem 0;border-top:1px solid var(--rule)}
.entry:last-child{border-bottom:1px solid var(--rule)}
.when{display:flex;flex-direction:column;gap:.35rem;padding-top:.1rem}
.range b{display:block;font-size:1.75rem;line-height:1;font-weight:700;letter-spacing:-.02em}
.range .to{display:block;font-size:.9rem;color:var(--sub);margin-top:.3rem}
.range small{font-size:.85rem;font-weight:500;margin-left:.25rem;letter-spacing:0}
.ph{font-size:.85rem;font-weight:500;color:var(--blue)}
.p-soon .ph{color:var(--amber)}.p-closing .ph,.p-last .ph{color:var(--red)}.p-unknown .ph{color:var(--sub);font-weight:400}
.p-last .range b,.p-closing .range b{color:var(--red)}
.body{min-width:0}
.body h3{font-size:1.4rem;line-height:1.3;font-weight:700;letter-spacing:-.015em;margin:.35rem 0 .2rem;word-break:keep-all;overflow-wrap:anywhere}
.new{display:inline-block;vertical-align:middle;font-size:.72rem;font-weight:700;color:var(--on);background:var(--red);border-radius:.3rem;padding:.05rem .4rem;letter-spacing:0}
.facts{display:flex;flex-wrap:wrap;align-items:center;gap:.3rem .9rem;color:var(--sub);font-size:.9rem;margin:0}
.facts .kind{color:var(--ink);font-weight:500}
.facts .aud{font-size:.78rem;font-weight:500;border-radius:.3rem;padding:0 .4rem;margin-right:-.5rem}
.aud.a-y{background:var(--blue-soft);color:var(--blue)}
.aud.a-f{background:var(--rose-soft);color:var(--rose)}
.aud.a-g{background:var(--rule);color:var(--ink)}
.types .more{color:var(--sub);font-size:.85rem}
.supply{margin:.6rem 0 0;font-size:.95rem;max-width:40rem}
.types{list-style:none;margin:.6rem 0 0;padding:0;font-size:.95rem}
.types b{font-weight:500}
.fps{display:flex;gap:.6rem;overflow-x:auto;margin:.9rem 0 0;padding-bottom:.2rem}
.fp{flex:0 0 auto;text-decoration:none;font-size:.75rem;color:var(--sub);text-align:center}
.fp img{display:block;width:9.5rem;height:9.5rem;object-fit:contain;background:var(--fp);border-radius:10px;border:1px solid var(--rule);margin-bottom:.25rem}
.rent{margin:.9rem 0 0}
.rent summary{cursor:pointer;font-size:.92rem;font-weight:500;color:var(--blue);width:max-content;max-width:100%}
.rent .hint{font-size:.82rem;color:var(--sub);margin:.4rem 0}
.rent-fig{margin:.6rem 0 0}
.rent-fig > a{display:block;overflow-x:auto;background:#fff;border:1px solid var(--rule);border-radius:10px;padding:.5rem}
.rent-fig img{display:block;width:100%;min-width:32rem;height:auto}
.rent-fig figcaption{font-size:.82rem;color:var(--sub);margin:.45rem 0 0}
.rent-fig figcaption a{color:var(--blue)}
@media (prefers-reduced-motion:no-preference){.rent[open] .rent-fig{animation:drop .25s ease-out}@keyframes drop{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}}
.rent pre{overflow-x:auto;background:var(--sheet);border-radius:10px;padding:.85rem;font:12px/1.4 Consolas,"D2Coding",ui-monospace,monospace;margin:0}
.acts{display:flex;flex-wrap:wrap;gap:.5rem;margin:1rem 0 0}
.act{font-size:.88rem;text-decoration:none;padding:.4rem .85rem;border-radius:.5rem;border:1px solid var(--rule);background:var(--sheet)}
.act.main{background:var(--blue);border-color:var(--blue);color:var(--on);font-weight:500}
.act:hover{border-color:var(--ink)}.act.main:hover{filter:brightness(1.08)}
.later{margin:3.5rem 0 0}
.later p.lead{color:var(--sub);font-size:.92rem;margin:-.5rem 0 1rem;max-width:38rem}
.empty{padding:2rem 0;color:var(--sub)}
footer{margin:3rem 0 0;color:var(--sub);font-size:.82rem;max-width:40rem}
[hidden]{display:none!important}
@media (max-width:640px){
  .page{padding:1.75rem 1rem 3rem}
  .mast h1{font-size:1.6rem}
  .entry{grid-template-columns:1fr;gap:.6rem}
  .when{flex-direction:row;align-items:baseline;gap:.75rem;flex-wrap:wrap}
  .range b{display:inline;font-size:1.3rem}.range .to{display:inline;margin-left:.35rem}
  .tl-wrap{padding:1rem .75rem .75rem;border-radius:12px}
  .tl{grid-template-columns:7.5rem repeat(var(--n),1.9rem)}
}
</style></head><body>
<div class="page">
<header class="mast">
<h1>서울·경기·인천 공공주택 모집 공고</h1>
<p>LH·SH·서울시 청년안심주택의 임대·분양 모집 공고를 하루 세 번 모아요. 지금 넣을 수 있는 곳부터 보여 드려요.</p>
<div class="now"><span><b>${nOpen}</b>곳 접수 중</span><span class="soon"><b>${nSoon}</b>곳 접수 예정</span><span><b>${entries.length - nOpen - nSoon}</b>곳 일정 확인 필요</span></div>
<div class="filters" role="group" aria-label="신청 대상" data-f="aud">
<span class="flabel">대상</span>
<button type="button" data-v="all" aria-pressed="true">모두 ${entries.length}</button>
${["청년", "신혼", "일반"].map((a) => `<button type="button" data-v="${a}" aria-pressed="false">${AUD_LABEL[a]} ${audCnt(a)}</button>`).join("\n")}
</div>
<div class="filters" role="group" aria-label="주택 유형" data-f="kind">
<span class="flabel">유형</span>
<button type="button" data-v="all" aria-pressed="true">모두</button>
${kinds.map(([k, n]) => `<button type="button" data-v="${esc(k)}" aria-pressed="false">${esc(k)} ${n}</button>`).join("\n")}
</div>
<p class="fhint">청년은 만 19~39세, 신혼·신생아는 신혼부부·예비부부·신생아 가구, 일반은 소득·자산 기준을 맞춘 무주택 세대 대상 공고예요. 한 공고에 여러 대상이 있으면 모두 표시돼요. 고령자·장애인·한부모·다자녀·영구임대 공고는 뺐어요.</p>
${errors.length ? `<p class="err">이번 갱신에서 일부 출처를 못 읽었어요: ${esc(errors.join(" / "))}. 다음 갱신 때 다시 시도해요.</p>` : ""}
</header>
${timeline(dated, today)}
<section class="list" aria-labelledby="list-h">
<h2 id="list-h" class="sec">접수 순서대로</h2>
${dated.map((e) => entry(e, newIds.has(e.it.id))).join("\n") || '<p class="empty">지금 접수 중이거나 예정된 공고가 없어요.</p>'}
</section>
${undated.length ? `<section class="later" aria-labelledby="later-h"><h2 id="later-h" class="sec">일정은 공고문에서 확인</h2><p class="lead">게시판 본문에 접수 기간이 없는 공고예요. 운영기관이 따로 받는 경우가 많으니 공고문을 열어 신청 방법을 확인하세요.</p>${undated.map((e) => entry(e, newIds.has(e.it.id))).join("\n")}</section>` : ""}
<p class="empty" id="none" hidden>고른 조건에 맞는 모집 공고가 지금은 없어요. 다른 대상이나 유형을 골라 보세요.</p>
<footer>${esc(updatedAt)}에 갱신했어요. 다음 갱신은 ${nextRun(new Date())}이에요. 자격과 금액은 반드시 공고문 원문으로 확인하세요.</footer>
</div>
<script>
(function(){
  var cur={aud:"all",kind:"all"};
  var groups=document.querySelectorAll(".filters[data-f]");
  groups.forEach(function(g){var f=g.dataset.f;try{var s=localStorage.getItem("hna-"+f);g.querySelectorAll("button").forEach(function(b){if(b.dataset.v===s)cur[f]=s})}catch(e){}});
  function apply(){
    var shown=0;
    groups.forEach(function(g){g.querySelectorAll("button").forEach(function(b){b.setAttribute("aria-pressed",String(b.dataset.v===cur[g.dataset.f]))})});
    document.querySelectorAll(".entry").forEach(function(el){var ok=(cur.aud==="all"||(" "+el.dataset.aud+" ").indexOf(" "+cur.aud+" ")>=0)&&(cur.kind==="all"||el.dataset.kind===cur.kind);el.hidden=!ok;if(ok)shown++});
    document.querySelectorAll(".later").forEach(function(sec){sec.hidden=!sec.querySelector(".entry:not([hidden])")});
    document.querySelectorAll(".tl-label,.bar").forEach(function(el){var t=document.getElementById(el.getAttribute("href").slice(1));el.style.opacity=t&&t.hidden?".25":""});
    document.getElementById("none").hidden=shown>0;
    try{localStorage.setItem("hna-aud",cur.aud);localStorage.setItem("hna-kind",cur.kind)}catch(e){}
  }
  groups.forEach(function(g){g.querySelectorAll("button").forEach(function(b){b.addEventListener("click",function(){cur[g.dataset.f]=b.dataset.v;apply()})})});
  apply();
})();
</script>
</body></html>`
  fs.writeFileSync(file, html, "utf8")
}

module.exports = { writeReport }
