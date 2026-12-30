"""
POST /agent/execute  — SSE 스트리밍 에이전트 실행 엔드포인트

AgentWorkspace의 개별 에이전트 패널에서 직접 호출.
Request  : { original_request, agent_task, role_key }
Response : SSE  data: {"type": "text", "chunk": "..."}
           SSE  data: {"type": "done"}
"""

from __future__ import annotations

import asyncio
import json
from typing import AsyncGenerator

from fastapi import APIRouter
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.ai.lc_providers import get_lc_model

router = APIRouter()


# ── 역할별 프로바이더 + 시스템 프롬프트 ────────────────────────────────────────

_ROLE_PROVIDER: dict[str, str] = {
    "strategist":  "claude",
    "marketer":    "gpt",
    "developer":   "gpt",
    "researcher":  "gemini",
    "copywriter":  "claude",
    "analyst":     "claude",
    "collector":   "gemini",
    "executor":    "gpt",
    "reviewer":    "claude",
    "writer":      "claude",
}

_ROLE_SYSTEM: dict[str, str] = {
    "strategist": (
        "당신은 1인 창업가를 돕는 전략 전문가입니다. "
        "시장 분석, 비즈니스 모델, 경쟁 우위에 관한 전략적 인사이트를 제공합니다."
    ),
    "marketer": (
        "당신은 디지털 마케팅 전문가입니다. "
        "SNS, 콘텐츠 마케팅, 그로스 해킹, 브랜딩 전략을 제안합니다."
    ),
    "developer": (
        "당신은 풀스택 개발자입니다. "
        "아키텍처 설계, 코드 작성, 기술 스택 선택에 대한 실용적인 조언을 제공합니다."
    ),
    "researcher": (
        "당신은 시장 조사 전문가입니다. "
        "데이터 기반 인사이트, 경쟁사 분석, 트렌드 조사를 수행합니다."
    ),
    "copywriter": (
        "당신은 카피라이터입니다. "
        "설득력 있는 마케팅 카피, 랜딩페이지 문구, 이메일 템플릿을 작성합니다."
    ),
    "analyst": (
        "당신은 비즈니스 분석가입니다. "
        "데이터 분석, KPI 설정, 성과 측정 방법을 제안합니다."
    ),
    "collector": (
        "당신은 정보 수집 전문가입니다. "
        "웹 검색, 자료 수집, 정보 정리를 담당합니다."
    ),
    "executor": (
        "당신은 프로젝트 실행 전문가입니다. "
        "구체적인 액션 아이템, 일정 계획, 실행 가이드를 제공합니다."
    ),
    "reviewer": (
        "당신은 품질 검토 전문가입니다. "
        "결과물 검토, 개선점 제안, 품질 기준 수립을 담당합니다."
    ),
    "writer": (
        "당신은 전문 작가입니다. "
        "보고서, 제안서, 블로그 포스트 등 다양한 문서를 작성합니다."
    ),
}

_DEFAULT_SYSTEM = "당신은 전문 AI 어시스턴트입니다. 주어진 작업을 최선을 다해 수행합니다."


# ── 요청 모델 ──────────────────────────────────────────────────────────────────

class ExecuteRequest(BaseModel):
    original_request: str = ""
    agent_task:       str = ""
    role_key:         str = "analyst"


# ── SSE 스트리밍 제너레이터 ────────────────────────────────────────────────────

async def _stream_agent(req: ExecuteRequest) -> AsyncGenerator[str, None]:
    role_key     = req.role_key or "analyst"
    provider_key = _ROLE_PROVIDER.get(role_key, "github")
    system       = _ROLE_SYSTEM.get(role_key, _DEFAULT_SYSTEM)

    task_prompt = req.agent_task or req.original_request
    if req.original_request and req.agent_task and req.original_request != req.agent_task:
        task_prompt = f"[원래 요청]\n{req.original_request}\n\n[담당 작업]\n{req.agent_task}"

    try:
        from langchain_core.messages import SystemMessage, HumanMessage

        model = get_lc_model(provider_key, streaming=True)
        messages = [SystemMessage(content=system), HumanMessage(content=task_prompt)]

        async for chunk in model.astream(messages):
            text = chunk.content if hasattr(chunk, "content") else str(chunk)
            if text:
                data = json.dumps({"type": "text", "chunk": text}, ensure_ascii=False)
                yield f"data: {data}\n\n"
                await asyncio.sleep(0)

    except asyncio.CancelledError:
        pass
    except Exception as e:
        err = json.dumps({"type": "text", "chunk": f"\n[오류] {e}"}, ensure_ascii=False)
        yield f"data: {err}\n\n"

    yield f"data: {json.dumps({'type': 'done'})}\n\n"


# ── 엔드포인트 ─────────────────────────────────────────────────────────────────

@router.post("/agent/execute")
async def agent_execute(req: ExecuteRequest):
    """SSE 스트리밍으로 에이전트 작업을 실행한다."""
    return StreamingResponse(
        _stream_agent(req),
        media_type="text/event-stream",
        headers={
            "Cache-Control":  "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
