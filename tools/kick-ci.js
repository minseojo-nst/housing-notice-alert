// GitHub 예약 실행(cron)이 밀리거나 빠졌을 때 PC 작업 스케줄러에서 사이트 갱신을 대신 요청함
// 최근 staleHours 안에 실행 기록이 없을 때만 workflow_dispatch를 보냄. 토큰은 gh 로그인 정보에서 읽어 환경 변수로만 넘김
"use strict"

const fs = require("fs")
const os = require("os")
const path = require("path")
const { execFileSync } = require("child_process")

function ghExe() {
  const scoop = path.join(os.homedir(), "scoop", "shims", "gh.exe")
  return fs.existsSync(scoop) ? scoop : "gh"
}

function kickCi(ci, log = () => {}) {
  if (!ci || !ci.repo) return
  const gh = ghExe()
  const run = (args, env) =>
    execFileSync(gh, args, { env, windowsHide: true, timeout: 30000, stdio: ["ignore", "pipe", "pipe"] }).toString("utf8").trim()
  const env = { ...process.env }
  if (ci.account) env.GH_TOKEN = run(["auth", "token", "--user", ci.account], process.env)
  const runs = JSON.parse(run(["run", "list", "-R", ci.repo, "-w", ci.workflow, "--limit", "1", "--json", "createdAt,status"], env))
  const last = runs[0]
  const ageH = last ? (Date.now() - Date.parse(last.createdAt)) / 3600000 : Infinity
  if (last && (last.status !== "completed" || ageH < (ci.staleHours || 4))) return
  run(["workflow", "run", ci.workflow, "-R", ci.repo], env)
  log(`사이트 갱신 요청: ${ci.repo} (마지막 실행 ${last ? ageH.toFixed(1) + "시간 전" : "없음"})`)
}

module.exports = { kickCi }

if (require.main === module) {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config.json"), "utf8"))
  kickCi(cfg.ci, console.log)
}
