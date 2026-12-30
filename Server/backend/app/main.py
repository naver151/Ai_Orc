import asyncio
import json

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from app.db import Base, engine
from app.routes.workspace import router as workspace_router   # project + 파일시스템 통합
from app.routes.orch_logs import router as orch_logs_router
from app.routes.chat import router as chat_router
from app.routes.performance import router as performance_router
from app.routes.execute import router as execute_router
from app.connection_manager import connection_manager
from app.ai.agent_runner import agent_manager

# DB 테이블 초기화 (새 테이블 생성)
Base.metadata.create_all(bind=engine)

# ── 스키마 마이그레이션 (기존 테이블 컬럼 추가) ──────────────────
# create_all은 새 테이블만 만들고 기존 테이블은 수정하지 않으므로
# 누락된 컬럼을 ALTER TABLE로 안전하게 추가한다.
def _run_migrations() -> None:
    migrations = [
        # projects 테이블 — workspace_path, created_at 컬럼 추가
        "ALTER TABLE projects ADD COLUMN IF NOT EXISTS workspace_path VARCHAR;",
        "ALTER TABLE projects ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();",
        # workspace_files — updated_at, task_id 컬럼 보장
        "ALTER TABLE workspace_files ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW();",
        "ALTER TABLE workspace_files ADD COLUMN IF NOT EXISTS task_id INTEGER;",
        # project_tasks — result_files JSON 컬럼 보장
        "ALTER TABLE project_tasks ADD COLUMN IF NOT EXISTS result_files JSONB DEFAULT '[]'::jsonb;",
        # project_sessions — tasks_done JSON 컬럼 보장
        "ALTER TABLE project_sessions ADD COLUMN IF NOT EXISTS tasks_done JSONB DEFAULT '[]'::jsonb;",
        # orchestration_logs — 토큰/비용 추적 컬럼
        "ALTER TABLE orchestration_logs ADD COLUMN IF NOT EXISTS token_usage JSONB;",
    ]
    with engine.connect() as conn:
        for sql in migrations:
            try:
                conn.execute(__import__("sqlalchemy").text(sql))
            except Exception as e:
                print(f"[migration] 건너뜀: {e}")
        conn.commit()

try:
    _run_migrations()
    print("[migration] 스키마 마이그레이션 완료")
except Exception as _e:
    print(f"[migration] 마이그레이션 실패 (무시): {_e}")

app = FastAPI(title="AI Crew Commander Backend")

# ── CORS 설정 (React 개발 서버 허용) ─────────────────────────
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── REST 라우터 ───────────────────────────────────────────────
app.include_router(workspace_router)   # /projects/ + /projects/{id}/workspace/
app.include_router(orch_logs_router)
app.include_router(chat_router)
app.include_router(performance_router)
app.include_router(execute_router)     # /agent/execute SSE 스트리밍


# ── 헬스 체크 ─────────────────────────────────────────────────
@app.get("/")
def root():
    return {"message": "AI Crew Commander backend running"}


@app.get("/health")
def health():
    return {"status": "ok"}


# ── WebSocket 엔드포인트 ──────────────────────────────────────
@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    """
    프론트엔드와의 실시간 양방향 통신 허브.

    수신 액션 (frontend → backend):
      spawn   : 에이전트 슬롯 생성  { action, aiName, provider? }
      prompt  : 명령 전송           { action, aiName, text }
      pause   : 일시 정지           { action, aiName }
      resume  : 재개                { action, aiName }
      kill    : 에이전트 종료       { action, aiName }

    송신 메시지 (backend → frontend):
      { type: "log",      aiName, message }
      { type: "progress", aiName, percent }
      { type: "status",   aiName, status  }
    """
    await connection_manager.connect(websocket)
    try:
        while True:
            raw = await websocket.receive_text()
            try:
                data = json.loads(raw)
            except json.JSONDecodeError:
                continue

            action: str = data.get("action", "")
            ai_name: str = data.get("aiName", "").strip()

            if not ai_name:
                continue

            # ── spawn: 에이전트 등록 ─────────────────────────
            if action == "spawn":
                provider   = data.get("provider", "github")
                is_manager = data.get("isManager", False)
                role       = data.get("role", "")
                state = agent_manager.get_or_create(ai_name, provider)
                state.is_manager_flag = is_manager   # 명시적 플래그 저장
                state.role = role
                await websocket.send_json({
                    "type": "status",
                    "aiName": ai_name,
                    "status": "READY",
                })

            # ── prompt: AI 호출 및 스트리밍 ──────────────────
            elif action == "prompt":
                text: str = data.get("text", "").strip()
                if not text:
                    continue

                # projectId가 있으면 워크스페이스 모드로 실행
                project_id: int | None = data.get("projectId") or None

                state = agent_manager.get_or_create(ai_name)

                # 이전 작업이 실행 중이면 취소 후 새 작업 시작
                if state.current_task and not state.current_task.done():
                    state.current_task.cancel()
                    await asyncio.sleep(0)  # 취소가 처리될 틈을 줌

                state.is_killed = False
                state._pause_event.set()

                # 첫 번째 에이전트(관리자)이면 오케스트레이션, 아니면 일반 채팅
                if agent_manager.is_manager(ai_name):
                    state.current_task = asyncio.create_task(
                        agent_manager.run_orchestrated_prompt(
                            ai_name, text, websocket, project_id=project_id
                        )
                    )
                else:
                    state.current_task = asyncio.create_task(
                        agent_manager.run_prompt(ai_name, text, websocket)
                    )

            # ── pause: 일시 정지 ──────────────────────────────
            elif action == "pause":
                state = agent_manager.get(ai_name)
                if state:
                    state.pause()
                    await websocket.send_json({
                        "type": "status",
                        "aiName": ai_name,
                        "status": "STOPPED",
                    })

            # ── resume: 재개 ──────────────────────────────────
            elif action == "resume":
                state = agent_manager.get(ai_name)
                if state:
                    state.resume()
                    await websocket.send_json({
                        "type": "status",
                        "aiName": ai_name,
                        "status": "RUNNING",
                    })

            # ── user_review: 사용자 교차검증 응답 ────────────
            elif action == "user_review":
                feedback  = data.get("feedback", "").strip()
                approved  = data.get("approved", True)
                # ai_name 자리에 managerName이 오거나 aiName이 올 수 있음
                manager_name = data.get("managerName", ai_name)
                agent_manager.set_user_review(manager_name, feedback, approved)

            # ── set_distribution: 분배 모드 변경 ────────────
            elif action == "set_distribution":
                mode = data.get("mode", "auto")   # "auto" | "manual"
                agent_manager.set_distribution_mode(ai_name, mode)
                await websocket.send_json({
                    "type":   "distribution_mode_set",
                    "aiName": ai_name,
                    "mode":   mode,
                })

            # ── kill: 에이전트 종료 ───────────────────────────
            elif action == "kill":
                agent_manager.remove(ai_name)

    except WebSocketDisconnect:
        connection_manager.disconnect(websocket)
    except Exception:
        connection_manager.disconnect(websocket)
