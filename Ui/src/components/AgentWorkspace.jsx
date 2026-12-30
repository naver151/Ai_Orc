import { useEffect, useRef, useState, useCallback } from 'react'
import styles from './AgentWorkspace.module.css'
import FileTreePanel from './FileTreePanel'
import FileViewer    from './FileViewer'

const sleep = ms => new Promise(r => setTimeout(r, ms))

const WS_URL  = 'ws://localhost:8000/ws'

// ── 파일명 추론 ────────────────────────────────────────────
function inferFilename(lang) {
  const map = {
    javascript: 'app.js', js: 'app.js',
    typescript: 'app.ts', ts: 'app.ts',
    jsx: 'App.jsx', tsx: 'App.tsx',
    python: 'script.py', py: 'script.py',
    css: 'styles.css', html: 'index.html',
    java: 'Main.java', go: 'main.go',
    rust: 'main.rs', bash: 'script.sh', sh: 'script.sh',
    sql: 'query.sql', json: 'data.json',
    yaml: 'config.yaml', yml: 'config.yml',
  }
  return map[lang?.toLowerCase()] || `file.${lang || 'txt'}`
}

// ── 코드 블록 파싱 ─────────────────────────────────────────
function parseCodeBlocks(text) {
  const blocks = []
  const regex = /```(\w*)\n([\s\S]*?)```/g
  let lastIndex = 0
  let match
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      blocks.push({ type: 'text', content: text.slice(lastIndex, match.index) })
    }
    const lang = match[1] || 'text'
    const rawCode = match[2]
    const lines = rawCode.split('\n')
    const firstLine = lines[0]?.trim() ?? ''
    let filename = null
    let code = rawCode
    const commentMatch = firstLine.match(/^(?:\/\/|#)\s*(.+)/)
    if (commentMatch) {
      const candidate = commentMatch[1].trim()
      if (candidate.includes('.') || candidate.includes('/')) {
        filename = candidate
        code = lines.slice(1).join('\n').replace(/^\n/, '')
      }
    }
    if (!filename) filename = inferFilename(lang)
    blocks.push({ type: 'code', lang, filename, content: code })
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < text.length) {
    blocks.push({ type: 'text', content: text.slice(lastIndex) })
  }
  return blocks
}

// ── 결과를 파일 뷰어 형태로 렌더링 ────────────────────────
function renderResult(container, text, stylesModule) {
  const s = stylesModule
  const blocks = parseCodeBlocks(text)
  container.innerHTML = ''

  blocks.forEach(block => {
    if (block.type === 'text') {
      const trimmed = block.content.trim()
      if (!trimmed) return
      const p = document.createElement('p')
      p.className = s.resultText
      p.textContent = trimmed
      container.appendChild(p)
      return
    }

    const viewer = document.createElement('div')
    viewer.className = s.fileViewer

    const header = document.createElement('div')
    header.className = s.fileViewerHeader

    const pathParts = block.filename.split('/')
    const breadcrumb = document.createElement('div')
    breadcrumb.className = s.filePath
    pathParts.forEach((part, i) => {
      const span = document.createElement('span')
      span.className = i === pathParts.length - 1 ? s.filePathFile : s.filePathDir
      span.textContent = part
      breadcrumb.appendChild(span)
      if (i < pathParts.length - 1) {
        const sep = document.createElement('span')
        sep.className = s.filePathSep
        sep.textContent = ' / '
        breadcrumb.appendChild(sep)
      }
    })
    header.appendChild(breadcrumb)

    const copyBtn = document.createElement('button')
    copyBtn.className = s.copyBtn
    copyBtn.textContent = 'Copy'
    copyBtn.onclick = () => {
      navigator.clipboard.writeText(block.content).then(() => {
        copyBtn.textContent = 'Copied!'
        setTimeout(() => { copyBtn.textContent = 'Copy' }, 1500)
      })
    }
    header.appendChild(copyBtn)
    viewer.appendChild(header)

    const body = document.createElement('div')
    body.className = s.fileViewerBody

    const lineNums = document.createElement('div')
    lineNums.className = s.lineNums

    const codeContent = document.createElement('div')
    codeContent.className = s.codeContent

    const codeLines = block.content.split('\n')
    if (codeLines[codeLines.length - 1] === '') codeLines.pop()

    codeLines.forEach((line, i) => {
      const numEl = document.createElement('div')
      numEl.className = s.lineNum
      numEl.textContent = i + 1
      lineNums.appendChild(numEl)

      const lineEl = document.createElement('div')
      lineEl.className = s.codeLine
      lineEl.textContent = line === '' ? ' ' : line
      codeContent.appendChild(lineEl)
    })

    body.appendChild(lineNums)
    body.appendChild(codeContent)
    viewer.appendChild(body)
    container.appendChild(viewer)
  })
}

// ── 결과 패널 표시 ────────────────────────────────────────
function showResult(result, stream, work, styles, agents, lastAgentOutput) {
  const resultContent = result.querySelector(`.${styles.resultContent}`)
  if (resultContent) {
    if (lastAgentOutput) {
      renderResult(resultContent, lastAgentOutput, styles)
    } else {
      const p = document.createElement('p')
      p.className = styles.resultText
      p.textContent = `${agents.length}개의 에이전트가 협업하여 작업을 완료했습니다.`
      resultContent.appendChild(p)
    }
  }

  result.classList.add(styles.resultOverlay)
  result.scrollTop = 0

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      result.style.opacity = '1'
      result.style.transition = 'opacity 0.4s ease'
    })
  })

  const header = work.querySelector(`.${styles.workHeader}`)
  if (header && !header.querySelector(`.${styles.logViewBtn}`)) {
    const logBtn = document.createElement('button')
    logBtn.className = styles.logViewBtn
    logBtn.textContent = '로그 확인'
    header.appendChild(logBtn)

    let logVisible = false
    logBtn.addEventListener('click', () => {
      logVisible = !logVisible
      if (logVisible) {
        result.style.opacity = '0'
        result.style.pointerEvents = 'none'
        result.style.zIndex = '-1'
        logBtn.textContent = '결과 보기'
        stream.scrollTop = stream.scrollHeight
      } else {
        result.style.opacity = '1'
        result.style.pointerEvents = 'auto'
        result.style.zIndex = '10'
        logBtn.textContent = '로그 확인'
      }
    })
  }
}

// ── provider 키 변환 ──────────────────────────────────────
function toProviderKey(aiType) {
  return 'github'   // GitHub 토큰만 사용 — claude/gemini 선택돼도 github으로 통일
}

function _getUid() {
  try { return JSON.parse(localStorage.getItem('aiorc_user'))?.uid ?? null } catch { return null }
}

// ── 에이전트 패널 HTML 템플릿 ─────────────────────────────
function makePanelHTML(a, s) {
  return `
    <div class="${s.aDot} ${s.pulse}" style="background:${a.color}"></div>
    <div class="${s.aInfo}">
      <div class="${s.aName}">${a.name}</div>
      <div class="${s.aAi}" style="color:${a.color}">${a.aiType?.toUpperCase() ?? 'AI'}</div>
      ${a.task ? `<div class="${s.aTask}">${a.task}</div>` : ''}
    </div>
    <div class="${s.aControls}">
      <button class="${s.ctrlBtn} ${s.pauseBtn}" data-name="${a.name}" data-paused="false" title="일시정지">⏸</button>
      <button class="${s.ctrlBtn} ${s.killBtn}"  data-name="${a.name}" title="종료">✕</button>
    </div>
    <div class="${s.aSpinner}" style="border-top-color:${a.color}"></div>
  `
}

// ── 마크다운 내보내기 ─────────────────────────────────────
// ── 마크다운 → HTML 변환 (경량 파서) ────────────────────────
function _mdToHtml(md) {
  if (!md) return ''
  let html = md
    // 코드 블록 (``` ... ```)
    .replace(/```[\w]*\n?([\s\S]*?)```/g, (_, code) =>
      `<pre><code>${code.replace(/</g,'&lt;').replace(/>/g,'&gt;')}</code></pre>`)
    // 인라인 코드
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    // ### h3
    .replace(/^### (.+)$/gm, '<h3>$1</h3>')
    // ## h2
    .replace(/^## (.+)$/gm, '<h2>$1</h2>')
    // # h1
    .replace(/^# (.+)$/gm, '<h1>$1</h1>')
    // **bold**
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    // *italic*
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    // 인용문 > ...
    .replace(/^> (.+)$/gm, '<blockquote>$1</blockquote>')
    // 수평선
    .replace(/^---$/gm, '<hr>')

  // 표 처리
  html = html.replace(/((?:^\|.+\|\n)+)/gm, (tableBlock) => {
    const rows = tableBlock.trim().split('\n')
    let tableHtml = '<table>'
    rows.forEach((row, i) => {
      if (/^\|[-| :]+\|$/.test(row.trim())) return // 구분선 행 스킵
      const cells = row.split('|').filter((_, ci) => ci > 0 && ci < row.split('|').length - 1)
      const tag = (i === 0) ? 'th' : 'td'
      tableHtml += '<tr>' + cells.map(c => `<${tag}>${c.trim()}</${tag}>`).join('') + '</tr>'
    })
    tableHtml += '</table>'
    return tableHtml
  })

  // 목록 (- item)
  html = html.replace(/((?:^[-•] .+\n?)+)/gm, (block) => {
    const items = block.trim().split('\n')
      .map(l => `<li>${l.replace(/^[-•] /, '')}</li>`).join('')
    return `<ul>${items}</ul>`
  })

  // 번호 목록 (1. item)
  html = html.replace(/((?:^\d+\. .+\n?)+)/gm, (block) => {
    const items = block.trim().split('\n')
      .map(l => `<li>${l.replace(/^\d+\. /, '')}</li>`).join('')
    return `<ol>${items}</ol>`
  })

  // 빈 줄 → 단락 구분
  html = html.replace(/\n\n+/g, '</p><p>')
  return `<p>${html}</p>`
}

// ── 보고서 HTML 생성 ─────────────────────────────────────────
function _buildReportHtml(request, agents, nameToState, synthesis) {
  const date = new Date().toLocaleString('ko-KR')
  const title = request || 'AI 팀 분석 결과'

  const sections = agents
    .map(a => {
      const text = nameToState[a.name]?.fullText ?? ''
      if (!text.trim()) return ''
      return `
        <div class="section">
          <h2 class="section-title">
            <span class="agent-dot" style="background:${a.color || '#7c6dfa'}"></span>
            ${a.name}
          </h2>
          <div class="section-body">${_mdToHtml(text.trim())}</div>
        </div>`
    }).join('')

  const synthSection = synthesis?.trim() ? `
    <div class="section synthesis">
      <h2 class="section-title">📋 최종 종합</h2>
      <div class="section-body">${_mdToHtml(synthesis.trim())}</div>
    </div>` : ''

  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;600;700&display=swap');
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Noto Sans KR', 'Apple SD Gothic Neo', sans-serif;
      font-size: 14px; line-height: 1.8; color: #1a1a2e;
      max-width: 840px; margin: 0 auto; padding: 48px 40px;
    }
    .cover { margin-bottom: 40px; padding-bottom: 24px; border-bottom: 3px solid #2e4057; }
    .cover h1 { font-size: 24px; font-weight: 700; color: #2e4057; margin-bottom: 8px; }
    .cover .meta { font-size: 12px; color: #888; }
    .section { margin-bottom: 36px; break-inside: avoid; }
    .section-title {
      font-size: 16px; font-weight: 700; color: #2e4057;
      padding: 10px 14px; margin-bottom: 14px;
      background: #f0f4f8; border-radius: 6px;
      display: flex; align-items: center; gap: 10px;
    }
    .agent-dot { width: 10px; height: 10px; border-radius: 50%; flex-shrink: 0; }
    .synthesis .section-title { background: #e8f0fe; }
    .section-body { padding: 0 4px; }
    h1 { font-size: 20px; color: #2e4057; margin: 20px 0 10px; }
    h2 { font-size: 16px; color: #2e4057; margin: 16px 0 8px; }
    h3 { font-size: 14px; font-weight: 600; margin: 12px 0 6px; }
    p { margin-bottom: 10px; }
    ul, ol { margin: 8px 0 12px 20px; }
    li { margin-bottom: 4px; }
    strong { font-weight: 700; }
    em { font-style: italic; color: #555; }
    code { background: #f1f5f9; padding: 2px 6px; border-radius: 4px; font-family: monospace; font-size: 12px; }
    pre { background: #f1f5f9; padding: 14px; border-radius: 6px; overflow-x: auto; margin: 10px 0; }
    pre code { background: none; padding: 0; }
    blockquote { border-left: 3px solid #2e4057; padding: 8px 14px; background: #f8fafc; color: #555; margin: 10px 0; }
    table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 13px; }
    th { background: #2e4057; color: #fff; padding: 8px 12px; text-align: left; }
    td { border: 1px solid #dde; padding: 8px 12px; }
    tr:nth-child(even) td { background: #f8fafc; }
    hr { border: none; border-top: 1px solid #dde; margin: 20px 0; }
    @media print {
      body { padding: 20px; }
      .section { page-break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="cover">
    <h1>${title}</h1>
    <div class="meta">생성 일시: ${date} &nbsp;|&nbsp; AI.Orc 멀티에이전트 분석</div>
  </div>
  ${sections}
  ${synthSection}
</body>
</html>`
}

// ── 내보내기 버튼 표시 ───────────────────────────────────────
function _showExportBtn(resultEl, request, agents, nameToState, synthesis, styles) {
  if (!resultEl) return
  const existing = resultEl.querySelector('[data-export-wrap]')
  if (existing) return

  const wrap = document.createElement('div')
  wrap.dataset.exportWrap = '1'
  wrap.style.cssText = 'display:flex;gap:8px;justify-content:center;margin-top:20px;flex-wrap:wrap;'

  // ── PDF 내보내기 ──
  const pdfBtn = document.createElement('button')
  pdfBtn.textContent = '📑 PDF로 내보내기'
  pdfBtn.style.cssText = 'padding:8px 20px;background:#2e4057;color:#fff;border:none;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;'
  pdfBtn.onclick = () => {
    const html = _buildReportHtml(request, agents, nameToState, synthesis)
    const win  = window.open('', '_blank', 'width=900,height=700')
    if (!win) { alert('팝업이 차단됐습니다. 팝업을 허용해 주세요.'); return }
    win.document.write(html)
    win.document.close()
    // 폰트 로딩 후 인쇄
    win.addEventListener('load', () => {
      setTimeout(() => { win.focus(); win.print() }, 600)
    })
    // load 이미 완료된 경우 대비
    if (win.document.readyState === 'complete') {
      setTimeout(() => { win.focus(); win.print() }, 600)
    }
  }

  // ── 마크다운 내보내기 ──
  const mdBtn = document.createElement('button')
  mdBtn.textContent = '📄 마크다운 (.md)'
  mdBtn.style.cssText = 'padding:8px 20px;background:var(--surface,#1e1e2e);color:var(--text,#e0e0e0);border:1px solid var(--border,#333);border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;'
  mdBtn.onclick = () => {
    const lines = [`# ${request || 'AI 팀 분석 결과'}`, `\n> 생성 일시: ${new Date().toLocaleString('ko-KR')}\n`]
    agents.forEach(a => {
      const text = nameToState[a.name]?.fullText ?? ''
      if (!text.trim()) return
      lines.push(`## ${a.name}`, text.trim(), '')
    })
    if (synthesis?.trim()) lines.push('## 📋 최종 종합', synthesis.trim())
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
    const url  = URL.createObjectURL(blob)
    const a    = document.createElement('a')
    a.href = url; a.download = `AI_분석_${Date.now()}.md`; a.click()
    URL.revokeObjectURL(url)
  }

  wrap.appendChild(pdfBtn)
  wrap.appendChild(mdBtn)
  resultEl.appendChild(wrap)
}

// ── 메인 컴포넌트 ─────────────────────────────────────────
export default function AgentWorkspace({ agents, request, onDone, onError, onTokenUpdate, instant = false, projectId = null }) {
  const sceneRef   = useRef(null)
  const dotContRef = useRef(null)
  const workRef    = useRef(null)
  const listRef    = useRef(null)
  const streamRef  = useRef(null)
  const tabBarRef  = useRef(null)      // 탭 바
  const resultRef  = useRef(null)
  const runningRef = useRef(false)
  const wsRef      = useRef(null)      // WebSocket (컨트롤 버튼·개입 입력에서 공유)
  const agentsRef  = useRef([])        // 현재 에이전트 목록 (개입 UI용)

  // ── 실시간 개입 UI 상태 ───────────────────────────────
  const [ivOpen,   setIvOpen]   = useState(false)
  const [ivTarget, setIvTarget] = useState('')
  const [ivText,   setIvText]   = useState('')

  // ── 적응형 분배 슬라이더 상태 ────────────────────────
  const [distMode, setDistMode] = useState('auto')   // "auto" | "manual"

  // ── 파일 워크스페이스 UI 상태 ───────────────────────
  const [fileTreeVisible, setFileTreeVisible] = useState(false)
  const [lastFilePath,    setLastFilePath]    = useState(null)   // 마지막 생성 파일 (하이라이트)
  const [viewingFile,     setViewingFile]     = useState(null)   // FileViewer 표시 중인 파일

  // ── 사용자 교차검증 UI 상태 ──────────────────────────
  const [urOpen,        setUrOpen]        = useState(false)  // 검증 패널 표시
  const [urScores,      setUrScores]      = useState({})     // {worker: score}
  const [urManagerName, setUrManagerName] = useState('')     // 관리자 이름
  const [urCountdown,   setUrCountdown]   = useState(15)     // 카운트다운
  const [urFeedback,    setUrFeedback]    = useState('')     // 피드백 입력
  const [urShowInput,   setUrShowInput]   = useState(false)  // 피드백 입력창
  const urTimerRef = useRef(null)

  // 개입 전송
  const sendIntervention = () => {
    const ws   = wsRef.current
    const text = ivText.trim()
    if (!ws || ws.readyState !== WebSocket.OPEN || !text || !ivTarget) return

    // 스트림에 개입 로그 표시
    const stream = streamRef.current
    if (stream) {
      const el = document.createElement('div')
      el.className = styles.ivLog
      el.innerHTML =
        `<span class="${styles.ivLogIcon}">✎</span>` +
        `<span class="${styles.ivLogTarget}">${ivTarget}</span>` +
        `<span class="${styles.ivLogText}">${text}</span>`
      stream.appendChild(el)
      stream.scrollTop = stream.scrollHeight
    }

    // 백엔드로 전송 — prompt 액션이 실행 중 태스크를 취소하고 새 방향으로 재시작
    ws.send(JSON.stringify({ action: 'prompt', aiName: ivTarget, text }))
    setIvText('')
  }

  // ── 분배 모드 변경 ────────────────────────────────────
  const handleDistModeChange = (mode) => {
    setDistMode(mode)
    const ws = wsRef.current
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        action: 'set_distribution',
        aiName: agentsRef.current[0]?.name ?? '',
        mode,
      }))
    }
  }

  // ── 사용자 검증 전송 ─────────────────────────────────
  const sendUserReview = (approved, feedback = '') => {
    const ws = wsRef.current
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    ws.send(JSON.stringify({
      action:      'user_review',
      aiName:      urManagerName,
      managerName: urManagerName,
      approved,
      feedback,
    }))
    clearInterval(urTimerRef.current)
    setUrOpen(false)
    setUrFeedback('')
    setUrShowInput(false)
  }

  // 카운트다운 타이머 시작
  const startUrCountdown = (seconds) => {
    setUrCountdown(seconds)
    clearInterval(urTimerRef.current)
    urTimerRef.current = setInterval(() => {
      setUrCountdown(prev => {
        if (prev <= 1) {
          clearInterval(urTimerRef.current)
          setUrOpen(false)   // 타임아웃 → 자동 닫힘 (백엔드도 자동 진행)
          return 0
        }
        return prev - 1
      })
    }, 1000)
  }

  // projectId 있으면 마운트 즉시 FileTreePanel 표시 (이전 워크스페이스 파일 접근 가능)
  useEffect(() => {
    if (projectId) setFileTreeVisible(true)
  }, [projectId])

  // 컴포넌트 언마운트 시 WebSocket + 타이머 정리
  useEffect(() => {
    return () => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.close()
      }
      clearInterval(urTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!agents?.length || runningRef.current) return
    runningRef.current = true
    runAnimation(request)
  }, [agents])

  async function runAnimation(taskRequest) {
    const scene   = sceneRef.current
    const dotCont = dotContRef.current
    const work    = workRef.current
    const list    = listRef.current
    const stream  = streamRef.current
    const result  = resultRef.current
    if (!scene || !dotCont || !work || !list || !stream || !result) return

    const { width: W, height: H } = scene.getBoundingClientRect()
    const cx = W / 2
    const cy = H / 2
    const count = agents.length

    dotCont.innerHTML = ''
    list.innerHTML = ''
    stream.innerHTML = ''
    if (tabBarRef.current) tabBarRef.current.innerHTML = ''

    result.style.opacity = '0'
    result.style.transition = ''
    result.style.pointerEvents = ''
    result.style.zIndex = ''
    result.className = styles.resultPanel

    if (!instant) {
      // ── 1. 도트 생성 ──────────────────────────────────
      const dots = [], lbls = [], ovs = []
      agents.forEach((a, i) => {
        const dot = document.createElement('div')
        dot.className = styles.dotEl
        dot.style.cssText = `background:${a.color};left:${cx}px;top:${cy}px;`
        dotCont.appendChild(dot); dots.push(dot)

        const lbl = document.createElement('div')
        lbl.className = styles.dotLbl
        lbl.textContent = a.name
        lbl.style.cssText = `color:${a.color};left:${cx}px;top:${cy + 24}px;`
        dotCont.appendChild(lbl); lbls.push(lbl)

        const ov = document.createElement('div')
        ov.className = styles.dotOv
        ov.style.cssText = `background:${a.color};left:${cx}px;top:${cy}px;z-index:${count - i};`
        dotCont.appendChild(ov); ovs.push(ov)
      })

      // ── 2. 도트 등장 ──────────────────────────────────
      for (let i = 0; i < count; i++) {
        await sleep(i * 110)
        dots[i].style.transition = 'transform 0.5s cubic-bezier(0.34,1.56,0.64,1)'
        dots[i].style.transform  = 'translate(-50%,-50%) scale(1)'
      }
      await sleep(450)

      // ── 3. 도트 펼침 ──────────────────────────────────
      const spread = Math.min(300, W * 0.68)
      const xs = count === 1
        ? [cx]
        : Array.from({ length: count }, (_, i) => cx - spread / 2 + (spread / (count - 1)) * i)

      for (let i = 0; i < count; i++) {
        dots[i].style.transition = 'left 0.65s cubic-bezier(0.76,0,0.24,1)'
        dots[i].style.left = xs[i] + 'px'
        ovs[i].style.left  = xs[i] + 'px'
        lbls[i].style.left = xs[i] + 'px'
      }
      await sleep(750)
      lbls.forEach(l => { l.style.transition = 'opacity 0.3s'; l.style.opacity = '0.85' })
      await sleep(300)

      // ── 4. 도트 협업 바운스 ───────────────────────────
      const B = 20, P = 360
      for (let c = 0; c < 3; c++) {
        dots.forEach((d, i) => setTimeout(() => {
          d.style.transition = `top ${P}ms cubic-bezier(0.4,0,0.2,1)`
          d.style.top = (cy - B) + 'px'
          lbls[i].style.transition = `top ${P}ms`
          lbls[i].style.top = (cy - B + 24) + 'px'
        }, i * 70))
        await sleep(P + count * 70 + 60)

        dots.forEach((d, i) => setTimeout(() => {
          d.style.transition = `top ${P}ms cubic-bezier(0.4,0,0.2,1)`
          d.style.top = (cy + B) + 'px'
          lbls[i].style.top = (cy + B + 24) + 'px'
        }, i * 70))
        await sleep(P + count * 70 + 60)

        dots.forEach((d, i) => setTimeout(() => {
          d.style.transition = `top ${P * 0.7}ms cubic-bezier(0.4,0,0.2,1)`
          d.style.top = cy + 'px'
          lbls[i].style.top = (cy + 24) + 'px'
        }, i * 55))
        await sleep(P * 0.7 + count * 55 + 100)
      }

      lbls.forEach(l => { l.style.transition = 'opacity 0.25s'; l.style.opacity = '0' })
      await sleep(300)

      // ── 5. 에이전트 패널 생성 ─────────────────────────
      const panelEls = []
      agents.forEach(a => {
        const el = document.createElement('div')
        el.className = styles.agentItem
        el.innerHTML = makePanelHTML(a, styles)
        list.appendChild(el)
        panelEls.push(el)
      })

      // ── 6. 도트 → 배경 전환 ───────────────────────────
      const maxDim = Math.sqrt(W * W + H * H) * 2.2
      const sv = maxDim / 20

      for (let i = 0; i < count; i++) {
        dots[i].style.transition = 'transform 0.18s ease'
        dots[i].style.transform  = 'translate(-50%,-50%) scale(2.8)'
        await sleep(130)
        dots[i].style.transform  = 'translate(-50%,-50%) scale(0)'
        ovs[i].style.transition  = 'transform 0.7s cubic-bezier(0.76,0,0.24,1)'
        ovs[i].style.transform   = `translate(-50%,-50%) scale(${sv})`
        await sleep(i === count - 1 ? 420 : 160)
      }
      await sleep(200)

      work.style.opacity = '1'
      work.style.pointerEvents = 'all'
      const dotSceneEl = scene.querySelector(`.${styles.dotScene}`)
      dotSceneEl.style.opacity = '0'
      dotSceneEl.style.pointerEvents = 'none'
      await sleep(300)

      // ── 7. 에이전트 패널 등장 ─────────────────────────
      for (let i = 0; i < count; i++) {
        panelEls[i].classList.add(styles.show)
        await sleep(80)
      }
      await sleep(200)

      const liveTag = work.querySelector(`.${styles.liveTag}`)
      if (liveTag) liveTag.classList.add(styles.liveShow)

      await runAgents(taskRequest, agents, panelEls, stream, work, result)

    } else {
      // ── instant 모드: 도트 없이 바로 로그 화면 ────────
      const dotSceneEl = scene.querySelector(`.${styles.dotScene}`)
      if (dotSceneEl) {
        dotSceneEl.style.opacity = '0'
        dotSceneEl.style.pointerEvents = 'none'
      }
      work.style.opacity = '1'
      work.style.pointerEvents = 'all'

      const panelEls = []
      agents.forEach(a => {
        const el = document.createElement('div')
        el.className = `${styles.agentItem} ${styles.show}`
        el.innerHTML = makePanelHTML(a, styles)
        list.appendChild(el)
        panelEls.push(el)
      })

      const liveTag = work.querySelector(`.${styles.liveTag}`)
      if (liveTag) liveTag.classList.add(styles.liveShow)

      await runAgents(taskRequest, agents, panelEls, stream, work, result)
    }
  }

  // ── WebSocket 기반 에이전트 실행 ──────────────────────────
  async function runAgents(taskRequest, agents, panelEls, stream, work, result) {
    const count    = agents.length
    const progFill = work.querySelector(`.${styles.progFill}`)
    const progText = work.querySelector(`.${styles.progText}`)
    const liveTag  = work.querySelector(`.${styles.liveTag}`)
    const tabBar   = tabBarRef.current

    // 에이전트 이름 → 패널/섹션바디 맵
    const nameToPanel = {}
    const nameToSb    = {}
    const nameToState = {}
    const nameSections = {}  // agentName → section element

    agents.forEach((a, i) => {
      nameToPanel[a.name] = panelEls[i]

      const section = document.createElement('div')
      section.className = styles.section
      section.dataset.agentName = a.name   // 탭 show/hide용
      section.innerHTML = `
        <div class="${styles.sectionLabel}">
          <div class="${styles.sectionDot}" style="background:${a.color}"></div>
          <span class="${styles.sectionName}" style="color:${a.color}cc">${a.name}</span>
          <span class="${styles.sectionBadge}" style="background:${a.color}18;color:${a.color}">${(a.aiType || 'AI').toUpperCase()}</span>
        </div>
        ${a.task ? `<div class="${styles.sectionTask}" style="border-left-color:${a.color}40">배정 업무: ${a.task}</div>` : ''}
        <div class="${styles.sectionBody}" id="lgsb-${i}"></div>
      `
      stream.appendChild(section)
      section.classList.add(styles.sectionShow)
      nameSections[a.name] = section

      const sb = document.getElementById(`lgsb-${i}`)
      nameToSb[a.name]    = sb
      nameToState[a.name] = { lineBuffer: '', currentLineEl: null, fullText: '' }
    })
    stream.scrollTop = stream.scrollHeight

    // ── 탭 바 생성 ────────────────────────────────────────
    let activeTab = 'all'
    const unreadMap = {}
    agents.forEach(a => { unreadMap[a.name] = 0 })

    if (tabBar) {
      tabBar.innerHTML = ''

      // 전체 탭
      const allBtn = document.createElement('button')
      allBtn.className = `${styles.tab} ${styles.tabActive}`
      allBtn.dataset.tab = 'all'
      allBtn.textContent = '전체'
      tabBar.appendChild(allBtn)

      // 에이전트별 탭
      agents.forEach((a, i) => {
        const btn = document.createElement('button')
        btn.className = styles.tab
        btn.dataset.tab = a.name
        btn.innerHTML =
          `<span class="${styles.tabDot}" style="background:${a.color}"></span>` +
          `<span class="${styles.tabName}">${a.name}</span>` +
          `<span class="${styles.tabBadge}" style="background:${a.color}18;color:${a.color}">${(a.aiType || 'AI').toUpperCase()}</span>`
        tabBar.appendChild(btn)
      })

      // 탭 클릭 핸들러
      tabBar.addEventListener('click', (e) => {
        const btn = e.target.closest(`.${styles.tab}`)
        if (!btn) return
        const target = btn.dataset.tab
        activeTab = target

        // 활성 스타일
        tabBar.querySelectorAll(`.${styles.tab}`).forEach(t =>
          t.classList.toggle(styles.tabActive, t.dataset.tab === target)
        )
        // 섹션 show/hide
        Object.entries(nameSections).forEach(([name, sec]) => {
          sec.style.display = (target === 'all' || target === name) ? '' : 'none'
        })
        // 읽지 않은 뱃지 제거
        if (target !== 'all') {
          unreadMap[target] = 0
          const badge = btn.querySelector(`.${styles.tabUnread}`)
          if (badge) badge.remove()
        }
        stream.scrollTop = stream.scrollHeight
      })
    }

    // 읽지 않은 메시지 카운트 업데이트
    const updateUnread = (agentName) => {
      if (!tabBar || activeTab === 'all' || activeTab === agentName) return
      unreadMap[agentName] = (unreadMap[agentName] || 0) + 1
      const btn = tabBar.querySelector(`[data-tab="${agentName}"]`)
      if (!btn) return
      let badge = btn.querySelector(`.${styles.tabUnread}`)
      if (!badge) {
        badge = document.createElement('span')
        badge.className = styles.tabUnread
        btn.appendChild(badge)
      }
      badge.textContent = unreadMap[agentName] > 99 ? '99+' : unreadMap[agentName]
    }

    agents.forEach((_, i) => panelEls[i].classList.add(styles.running))

    let doneCount       = 0
    let lastOutput      = ''
    let synthesisText   = ''
    let backendDidSave  = false  // orchestration_synthesis 수신 시 true → 백엔드가 이미 저장
    // 에이전트별 token_usage 이벤트를 합산
    let accTokenUsage = { input_tokens: 0, output_tokens: 0, total_tokens: 0, calls: 0, cost_usd: 0, by_provider: {} }

    // 토큰 단위 스트리밍을 라인 버퍼로 렌더링
    const flushChunk = (agentName, chunk) => {
      const a     = agents.find(x => x.name === agentName)
      const sb    = nameToSb[agentName]
      const state = nameToState[agentName]
      if (!sb || !state) return

      state.fullText   += chunk
      state.lineBuffer += chunk
      lastOutput        = state.fullText

      const parts = state.lineBuffer.split('\n')
      const flush = (text, live) => {
        if (live) {
          if (!state.currentLineEl) {
            state.currentLineEl = document.createElement('div')
            state.currentLineEl.className = `${styles.logLine} ${styles.logShow}`
            state.currentLineEl.style.color = a ? `${a.color}99` : '#888'
            sb.appendChild(state.currentLineEl)
          }
          state.currentLineEl.textContent = text
        } else {
          if (state.currentLineEl) {
            state.currentLineEl.style.color = a?.color ?? '#ccc'
            if (text.trim()) state.currentLineEl.textContent = text
            state.currentLineEl = null
          } else if (text.trim()) {
            const el = document.createElement('div')
            el.className = `${styles.logLine} ${styles.logShow}`
            el.style.color = a?.color ?? '#ccc'
            el.textContent = text
            sb.appendChild(el)
          }
        }
        stream.scrollTop = stream.scrollHeight
      }

      if (parts.length > 1) {
        for (let j = 0; j < parts.length - 1; j++) flush(parts[j], false)
        state.lineBuffer = parts[parts.length - 1]
        if (state.lineBuffer) flush(state.lineBuffer, true)
      } else if (state.lineBuffer.trim()) {
        flush(state.lineBuffer, true)
      }
      updateUnread(agentName)
    }

    // 에이전트 완료 처리
    const markDone = (agentName) => {
      const panel = nameToPanel[agentName]
      if (!panel || panel.classList.contains(styles.done)) return
      panel.classList.remove(styles.running, styles.paused)
      panel.classList.add(styles.done)
      const spinner = panel.querySelector(`.${styles.aSpinner}`)
      if (spinner) {
        const a = agents.find(x => x.name === agentName)
        spinner.outerHTML = `<span class="${styles.aCheck}" style="color:${a?.color ?? '#4caf82'}">✓</span>`
      }
      // 완료된 에이전트의 컨트롤 버튼 비활성화
      panel.querySelectorAll(`.${styles.ctrlBtn}`).forEach(btn => {
        btn.disabled = true
        btn.style.opacity = '0.3'
      })
      doneCount++
      if (progFill) progFill.style.width = Math.round((doneCount / count) * 100) + '%'
      if (progText) progText.textContent  = `${doneCount} / ${count}`
    }

    // ── WebSocket 연결 ────────────────────────────────────
    let ws
    try {
      ws = new WebSocket(WS_URL)
      wsRef.current = ws

      await new Promise((resolve, reject) => {
        ws.onopen  = resolve
        ws.onerror = () => reject(new Error('WebSocket 연결 실패'))
        setTimeout(() => reject(new Error('연결 타임아웃')), 5000)
      })
    } catch (e) {
      console.error('[WS 연결 실패]', e)
      // 연결 실패 시 fallback 메시지
      agents.forEach(a => {
        if (nameToSb[a.name]) flushChunk(a.name, `[오류] 백엔드 서버에 연결할 수 없습니다.\n`)
      })
      if (liveTag) liveTag.classList.remove(styles.liveShow)
      if (progText) progText.textContent = '연결 실패'
      return
    }

    // ── 개입 UI 활성화 ────────────────────────────────────
    agentsRef.current = agents
    setIvTarget(agents[0]?.name ?? '')
    setIvOpen(true)

    // ── 에이전트 등록 (관리자 → 워커 순) ─────────────────
    agents.forEach((a, i) => {
      ws.send(JSON.stringify({
        action:    'spawn',
        aiName:    a.name,
        provider:  toProviderKey(a.aiType),
        isManager: i === 0,
        role:      a.roleKey ?? '',
      }))
    })

    await sleep(150)  // spawn 처리 대기

    // ── 컨트롤 버튼 이벤트 연결 ──────────────────────────
    agents.forEach(a => {
      const panel = nameToPanel[a.name]
      if (!panel) return

      const pauseBtn = panel.querySelector(`.${styles.pauseBtn}`)
      const killBtn  = panel.querySelector(`.${styles.killBtn}`)

      if (pauseBtn) {
        pauseBtn.addEventListener('click', () => {
          if (!ws || ws.readyState !== WebSocket.OPEN) return
          const isPaused = pauseBtn.dataset.paused === 'true'
          if (isPaused) {
            ws.send(JSON.stringify({ action: 'resume', aiName: a.name }))
            pauseBtn.textContent       = '⏸'
            pauseBtn.dataset.paused    = 'false'
            pauseBtn.title             = '일시정지'
            panel.classList.remove(styles.paused)
          } else {
            ws.send(JSON.stringify({ action: 'pause', aiName: a.name }))
            pauseBtn.textContent       = '▶'
            pauseBtn.dataset.paused    = 'true'
            pauseBtn.title             = '재개'
            panel.classList.add(styles.paused)
          }
        })
      }

      if (killBtn) {
        killBtn.addEventListener('click', () => {
          if (!ws || ws.readyState !== WebSocket.OPEN) return
          ws.send(JSON.stringify({ action: 'kill', aiName: a.name }))
          // UI 즉시 반영
          panel.classList.remove(styles.running, styles.paused)
          panel.classList.add(styles.killed)
          panel.querySelectorAll(`.${styles.ctrlBtn}`).forEach(b => {
            b.disabled = true; b.style.opacity = '0.3'
          })
          flushChunk(a.name, '\n[종료됨]\n')
        })
      }
    })

    // ── 관리자에게 프롬프트 전송 (projectId 포함 시 워크스페이스 모드) ──────
    ws.send(JSON.stringify({
      action:    'prompt',
      aiName:    agents[0].name,
      text:      taskRequest,
      projectId: projectId ?? undefined,
    }))

    // ── 메시지 수신 루프 ──────────────────────────────────
    await new Promise((resolve) => {
      ws.onmessage = (event) => {
        let evt
        try { evt = JSON.parse(event.data) } catch { return }

        const { type, aiName, message, status, task, from, to } = evt

        switch (type) {

          // 토큰 스트리밍
          case 'log':
            if (!aiName || !message) break
            if (nameToSb[aiName]) {
              flushChunk(aiName, message)
            } else {
              // 관리자 종합 단계 텍스트
              synthesisText += message
            }
            break

          // 에이전트 상태 변경
          case 'status':
            if (!aiName) break
            if (status === 'COMPLETED') {
              markDone(aiName)
            } else if (status === 'STOPPED') {
              nameToPanel[aiName]?.classList.add(styles.paused)
            } else if (status === 'RUNNING') {
              nameToPanel[aiName]?.classList.remove(styles.paused)
            }
            break

          // 현재 수행 중인 태스크 표시
          case 'current_task':
            if (!aiName) break
            if (task) {
              // 섹션 태스크 라벨 업데이트
              const sb = nameToSb[aiName]
              if (sb) {
                const taskEl = sb.parentElement?.querySelector(`.${styles.sectionTask}`)
                if (taskEl) taskEl.textContent = task
              }
            }
            break

          // 서브태스크 배정 이벤트
          case 'subtask_assign': {
            const targetSb = nameToSb[to] || nameToSb[from]
            if (targetSb) {
              const el = document.createElement('div')
              el.className = `${styles.logLine} ${styles.logShow} ${styles.assignLog}`
              el.textContent = `▸ [${from} → ${to}] ${message || ''}`
              targetSb.appendChild(el)
              stream.scrollTop = stream.scrollHeight
            }
            break
          }

          // 오케스트레이션 시작
          case 'orchestration_start':
            if (progText) progText.textContent = '실행 중...'
            break

          // 리뷰 단계 시작
          case 'review_start':
            if (progText) progText.textContent = '교차 검토 중...'
            break

          // 개별 워커 리뷰 시작
          case 'review_begin': {
            const sb = nameToSb[aiName]
            if (sb) {
              const reviewerModel = evt.reviewerModel ?? '리뷰어'
              const el = document.createElement('div')
              el.className = `${styles.logLine} ${styles.logShow} ${styles.reviewLabel}`
              el.textContent = `── ${reviewerModel} 교차 검토 중 ──`
              sb.appendChild(el)
              stream.scrollTop = stream.scrollHeight
            }
            break
          }

          // 개별 워커 리뷰 완료 (피드백 박스 + 점수 배지)
          case 'review_done': {
            const score = evt.score   // 1~10 or null
            const a     = agents.find(x => x.name === aiName)

            // ── 점수 색상 결정 ──
            const scoreColor =
              score == null   ? '#888' :
              score >= 8      ? 'var(--teal)' :
              score >= 5      ? '#f5a623' : '#ff5555'

            // ── 에이전트 패널 점수 배지 (aInfo 안에 삽입) ──
            const panel = nameToPanel[aiName]
            if (panel && score != null) {
              const badge = document.createElement('div')
              badge.className = styles.scoreBadge
              badge.style.background  = `${scoreColor}22`
              badge.style.color       = scoreColor
              badge.style.borderColor = `${scoreColor}55`
              badge.textContent = `${score}/10`
              // aInfo 내부에 추가 (flex 형제로 삽입하지 않음 → aInfo 너비 보존)
              const aInfo = panel.querySelector(`.${styles.aInfo}`)
              if (aInfo) aInfo.appendChild(badge)
            }

            // ── 스트림에 피드백 박스 ──
            const sb = nameToSb[aiName]
            if (sb && evt.feedback) {
              const scoreHTML = score != null
                ? `<span class="${styles.reviewScore}" style="background:${scoreColor}22;color:${scoreColor};border-color:${scoreColor}55">${score}/10</span>`
                : ''
              const box = document.createElement('div')
              box.className = styles.reviewBox
              box.innerHTML =
                `<div class="${styles.reviewBoxTitle}">📋 리뷰어 피드백 ${scoreHTML}</div>` +
                `<div class="${styles.reviewBoxBody}">${evt.feedback.replace(/\n/g, '<br>')}</div>`
              sb.appendChild(box)
              stream.scrollTop = stream.scrollHeight
            }
            break
          }

          // 사용자 교차검증 요청
          case 'user_review_request': {
            const scores  = evt.scores  ?? {}
            const timeout = evt.timeout ?? 15
            setUrScores(scores)
            setUrManagerName(aiName)
            setUrOpen(true)
            setUrShowInput(false)
            setUrFeedback('')
            startUrCountdown(timeout)
            if (progText) progText.textContent = '사용자 검증 대기 중...'
            break
          }

          // 사용자 교차검증 완료
          case 'user_review_done':
            clearInterval(urTimerRef.current)
            setUrOpen(false)
            if (progText) progText.textContent = evt.timedOut ? '자동 승인 후 종합 중...' : '검증 완료, 종합 중...'
            break

          // 종합 단계 시작
          case 'orchestration_synthesis':
            backendDidSave = true  // synthesize_node 실행 → _save_orch_log 호출 예정
            if (progText) progText.textContent = '종합 중...'
            break

          // ── 파일 워크스페이스 이벤트 ────────────────────
          // 파일 생성/수정 — 파일트리 패널 업데이트
          case 'file_written': {
            const path = evt.path
            if (path) {
              setFileTreeVisible(true)
              setLastFilePath(path)
            }
            // 스트림에 파일 생성 로그 표시
            if (aiName && nameToSb[aiName]) {
              const el = document.createElement('div')
              el.className = `${styles.logLine} ${styles.logShow} ${styles.fileLog}`
              el.innerHTML = `<span class="${styles.fileLogIcon}">📄</span><span>${evt.path}</span>`
              nameToSb[aiName].appendChild(el)
              stream.scrollTop = stream.scrollHeight
            }
            break
          }

          // 도구 호출 알림
          case 'tool_call': {
            if (aiName && nameToSb[aiName]) {
              const el = document.createElement('div')
              el.className = `${styles.logLine} ${styles.logShow} ${styles.toolLog}`
              el.innerHTML = `<span class="${styles.toolLogIcon}">🔧</span><span class="${styles.toolLogText}">${evt.message || ''}</span>`
              nameToSb[aiName].appendChild(el)
              stream.scrollTop = stream.scrollHeight
            }
            break
          }

          // 코드 실행 중
          case 'code_executing': {
            if (aiName && nameToSb[aiName]) {
              const el = document.createElement('div')
              el.className = `${styles.logLine} ${styles.logShow} ${styles.codeLog}`
              el.innerHTML = `<span class="${styles.codeLogIcon}">⚙️</span><span>코드 실행 중...</span>`
              nameToSb[aiName].appendChild(el)
              stream.scrollTop = stream.scrollHeight
            }
            break
          }

          // 코드 실행 완료
          case 'code_executed': {
            if (aiName && nameToSb[aiName]) {
              const isOk = (evt.message ?? '').startsWith('✅')
              const el = document.createElement('div')
              el.className = `${styles.logLine} ${styles.logShow} ${styles.codeResultLog}`
              el.style.borderLeftColor = isOk ? '#4caf82' : '#ff5555'
              el.textContent = evt.message || ''
              nameToSb[aiName].appendChild(el)
              stream.scrollTop = stream.scrollHeight
            }
            break
          }

          // 에이전트별 토큰 사용량 누적
          case 'token_usage': {
            accTokenUsage.input_tokens  += evt.inputTokens  ?? 0
            accTokenUsage.output_tokens += evt.outputTokens ?? 0
            accTokenUsage.total_tokens  += evt.totalTokens  ?? 0
            accTokenUsage.calls         += evt.calls        ?? 0
            accTokenUsage.cost_usd      += evt.costUsd      ?? 0
            const bp = evt.byProvider ?? {}
            Object.entries(bp).forEach(([prov, data]) => {
              const p = accTokenUsage.by_provider[prov] ?? { input: 0, output: 0, calls: 0 }
              p.input  += data.input  ?? 0
              p.output += data.output ?? 0
              p.calls  += data.calls  ?? 0
              accTokenUsage.by_provider[prov] = p
            })
            // 실시간 토큰 비용 상위 컴포넌트에 전달
            onTokenUpdate?.({ ...accTokenUsage })
            break
          }

          // 오케스트레이션 완료
          case 'orchestration_done':
            ws.close()
            resolve()
            break

          case 'error':
            console.error('[WS 서버 오류]', message)
            onError?.(message || '서버 오류가 발생했습니다.')
            break

          default:
            break
        }
      }

      ws.onerror = (e) => { console.error('[WS 오류]', e); resolve() }
      ws.onclose = ()  => resolve()
    })

    wsRef.current = null
    setIvOpen(false)   // 개입 패널 닫기

    // ── 미완료 패널 정리 ─────────────────────────────────
    agents.forEach(a => {
      if (nameToPanel[a.name]?.classList.contains(styles.running)) {
        markDone(a.name)
      }
      const state = nameToState[a.name]
      if (state?.lineBuffer?.trim()) flushChunk(a.name, '')
    })

    // ── 완료 처리 ─────────────────────────────────────────
    if (liveTag) liveTag.classList.remove(styles.liveShow)
    if (progText) progText.textContent = '완료 ✓'
    if (progFill) progFill.style.background = 'var(--teal)'

    const finalOutput = synthesisText || lastOutput
    await sleep(400)
    showResult(result, stream, work, styles, agents, finalOutput)

    // ── 오케스트레이션 로그 저장 ──────────────────────────
    // backendDidSave=true → synthesize_node 실행 완료, _save_orch_log 저장 예정 → 중복 저장 방지
    if (!backendDidSave) {
      try {
        await fetch('http://localhost:8000/orchestration-logs/ui', {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            request:          taskRequest,
            agents:           agents.map(a => ({ name: a.name, roleKey: a.roleKey, task: a.task ?? '', aiType: a.aiType })),
            worker_results:   agents.map(a => nameToState[a.name]?.fullText ?? ''),
            synthesis_result: finalOutput,
            token_usage:      accTokenUsage.total_tokens > 0 ? accTokenUsage : null,
          }),
        })
      } catch (e) {
        console.warn('[orch-log] 저장 실패:', e)
      }
    }

    // ── 마크다운 내보내기 버튼 표시 ────────────────────────
    _showExportBtn(result, taskRequest, agents, nameToState, finalOutput, styles)

    onDone?.({
      request:         taskRequest,
      agents,
      workerResults:   agents.map(a => nameToState[a.name]?.fullText ?? ''),
      synthesisResult: finalOutput,
      tokenUsage:      accTokenUsage,
    })
  }

  // 에이전트 없는 뷰어 모드 — 파일 트리만 전체 화면으로 표시
  const isViewerMode = !agents?.length

  return (
    <div ref={sceneRef} className={`${styles.scene} ${fileTreeVisible ? styles.withFileTree : ''} ${isViewerMode ? styles.viewerMode : ''}`}>

      {/* 도트 애니메이션 씬 — 에이전트 실행 중에만 표시 */}
      {!isViewerMode && (
        <div className={styles.dotScene}>
          <div ref={dotContRef} className={styles.dotContainer} />
        </div>
      )}

      {/* 워크 씬 — 뷰어 모드에서는 즉시 표시 (opacity 1, pointer-events on) */}
      <div ref={workRef} className={styles.workScene}
        style={isViewerMode ? { opacity: 1, pointerEvents: 'auto' } : {}}
      >

        {/* 상단 헤더 — 뷰어 모드에서 숨김 */}
        <div className={styles.workHeader} style={isViewerMode ? { display: 'none' } : {}}>
          {/* 적응형 분배 슬라이더 */}
          <div className={styles.distControl}>
            <span className={styles.distLabel}>분배</span>
            <button
              className={`${styles.distBtn} ${distMode === 'auto' ? styles.distBtnActive : ''}`}
              onClick={() => handleDistModeChange('auto')}
              title="AI 성능 데이터 기반 자동 배정"
            >
              🤖 자동
            </button>
            <button
              className={`${styles.distBtn} ${distMode === 'manual' ? styles.distBtnActive : ''}`}
              onClick={() => handleDistModeChange('manual')}
              title="관리자 AI가 직접 판단하여 배정"
            >
              ✏️ 수동
            </button>
            {distMode === 'auto' && (
              <span className={styles.distHint}>성능 데이터 기반 ε-greedy</span>
            )}
          </div>
        </div>

        {/* 본문 */}
        <div className={styles.workBody}>

          {/* 왼쪽: 에이전트 목록 — 뷰어 모드에서 숨김 */}
          {!isViewerMode && (
            <div className={styles.agentList}>
              <div className={styles.listHeader}>에이전트</div>
              <div ref={listRef} className={styles.listItems} />
            </div>
          )}
          {/* 숨겨진 ref 유지용 (runAnimation이 ref에 접근하므로) */}
          {isViewerMode && <div ref={listRef} style={{ display: 'none' }} />}

          {/* 오른쪽: 스트림 + 결과 — 뷰어 모드에서 숨김 */}
          <div className={styles.streamArea} style={isViewerMode ? { display: 'none' } : {}}>
            <div className={styles.streamHeader}>
              <div className={styles.streamTitle}>협업 스트림</div>
              <div className={styles.liveTag}>
                <div className={styles.liveDot} />
                LIVE
              </div>
              <div className={styles.progText} />
            </div>

            {/* 에이전트 탭 바 */}
            <div ref={tabBarRef} className={styles.tabBar} />

            <div ref={streamRef} className={styles.streamBody} />

            {/* ── 사용자 교차검증 패널 ── */}
            {urOpen && (
              <div className={styles.urPanel}>
                <div className={styles.urHeader}>
                  <span className={styles.urTitle}>🔍 사용자 검증</span>
                  <span className={styles.urTimer}>{urCountdown}s</span>
                  <div
                    className={styles.urTimerBar}
                    style={{ width: `${(urCountdown / 15) * 100}%` }}
                  />
                </div>

                {/* 점수 요약 */}
                <div className={styles.urScores}>
                  {Object.entries(urScores).map(([name, score]) => {
                    const color =
                      score == null ? '#888' :
                      score >= 8   ? 'var(--teal)' :
                      score >= 5   ? '#f5a623' : '#ff5555'
                    return (
                      <div key={name} className={styles.urScoreItem}>
                        <span className={styles.urScoreName}>{name}</span>
                        <span className={styles.urScoreBadge} style={{ color, borderColor: color }}>
                          {score != null ? `${score}/10` : 'N/A'}
                        </span>
                      </div>
                    )
                  })}
                </div>

                {/* 피드백 입력창 */}
                {urShowInput && (
                  <textarea
                    className={styles.urFeedbackInput}
                    value={urFeedback}
                    onChange={e => setUrFeedback(e.target.value)}
                    placeholder="어떤 부분이 부족한지 구체적으로 입력해주세요..."
                    rows={3}
                    autoFocus
                  />
                )}

                {/* 액션 버튼 */}
                <div className={styles.urActions}>
                  <button
                    className={`${styles.urBtn} ${styles.urBtnApprove}`}
                    onClick={() => sendUserReview(true)}
                  >
                    ✅ 승인
                  </button>

                  {!urShowInput ? (
                    <button
                      className={`${styles.urBtn} ${styles.urBtnFeedback}`}
                      onClick={() => { clearInterval(urTimerRef.current); setUrShowInput(true) }}
                    >
                      ✏️ 피드백
                    </button>
                  ) : (
                    <button
                      className={`${styles.urBtn} ${styles.urBtnFeedback}`}
                      onClick={() => sendUserReview(false, urFeedback)}
                      disabled={!urFeedback.trim()}
                    >
                      📨 전송
                    </button>
                  )}

                  <button
                    className={`${styles.urBtn} ${styles.urBtnSkip}`}
                    onClick={() => sendUserReview(true)}
                  >
                    ⏭ 건너뜀
                  </button>
                </div>
              </div>
            )}

            {/* ── 실시간 개입 입력 바 ── */}
            {ivOpen && (
              <div className={styles.ivBar}>
                <span className={styles.ivBarLabel}>✎ 개입</span>

                {/* 대상 에이전트 선택 */}
                <select
                  className={styles.ivSelect}
                  value={ivTarget}
                  onChange={e => setIvTarget(e.target.value)}
                >
                  {agentsRef.current.map((a, i) => (
                    <option key={a.name} value={a.name}>
                      {i === 0 ? `${a.name} (관리자)` : a.name}
                    </option>
                  ))}
                </select>

                {/* 개입 텍스트 입력 */}
                <input
                  className={styles.ivInput}
                  value={ivText}
                  onChange={e => setIvText(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      sendIntervention()
                    }
                  }}
                  placeholder={
                    ivTarget === agentsRef.current[0]?.name
                      ? '전체 방향을 바꾸려면 입력하세요... (재시작됩니다)'
                      : `${ivTarget}에게 새 지시를 입력하세요...`
                  }
                />

                <button
                  className={styles.ivBtn}
                  onClick={sendIntervention}
                  disabled={!ivText.trim()}
                >
                  전송
                </button>
              </div>
            )}

            <div className={styles.progressBar}>
              <div className={styles.progFill} />
            </div>

            {/* 결과 패널 */}
            <div ref={resultRef} className={styles.resultPanel}>
              <div className={styles.resultHeader}>
                <div className={styles.resultCheck}>✓</div>
                <span className={styles.resultTitle}>작업 완료</span>
              </div>
              <div className={styles.resultContent} />
            </div>
          </div>

          {/* 파일 트리 패널 — streamArea 오른쪽 컬럼 (뷰어 모드에서는 전체 너비) */}
          <FileTreePanel
            projectId={projectId}
            visible={fileTreeVisible || isViewerMode}
            onFileSelect={setViewingFile}
            newFilePath={lastFilePath}
            fullWidth={isViewerMode}
          />
        </div>
      </div>

      {/* 파일 뷰어 오버레이 */}
      <FileViewer
        projectId={projectId}
        filePath={viewingFile}
        onClose={() => setViewingFile(null)}
      />
    </div>
  )
}
