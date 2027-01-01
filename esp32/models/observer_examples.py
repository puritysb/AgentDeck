"""Render development and held-out phrases to files with the installed Korean voice."""
from pathlib import Path
import argparse
import subprocess

# Keep phrase order stable. Only p and n enter observer training.
p = (
    "오픈클로",
    "오픈 클로",
    "오픈클로.",
    "오픈클로!",
    "오픈클로?",
    "오픈클로 상태 알려줘",
    "오픈클로 지금 작업 상태 알려줘",
    "오픈클로, 누가 기다려?",
    "오픈클로 몇 개야",
    "오픈클로 지금 몇 개야",
)
n = (
    "오픈 글로",
    "오픈 카톡",
    "오픈 클라우드",
    "오븐 끄고 나가자",
    "클로드 코드",
    "오픈 카드",
    "오픈 클럽",
    "오픈 카페",
    "오픈 클래스",
    "오픈 크롬",
    "오픈 소스 프로젝트",
    "오픈클로버",
    "오픈 클래식",
    "오픈 클로즈",
    "지금 작업 상태 알려줘",
    "날씨 알려줘",
    "오늘 작업 내용이 궁금해",
    "클로버 네 잎",
    "오븐 클리너",
    "오픈 클라우드 서비스",
    "오늘 날씨 어때",
    "열어줘",
    "에이전트 덱",
    "클라우드 요금",
    "오픈클라우드로 옮겨",
    "오프라인 모드",
    "그렇게 해도 좋을 것 같아",
    "오늘 회의 일정",
    "그래 좋아",
    "오픈채팅방",
    "작업이 끝났어",
    "다시 시작해 줘",
    "하나 둘 셋 넷",
    "아니 아니 그거 말고",
    "창문 열고 청소해",
    "컴퓨터가 꺼졌어",
)
bp = (
    "오픈클로, 지금 돌아가는 작업 있어?",
    "오픈클로 이슈가 남아있니?",
    "오픈클로 진행 중인 세션 몇 개야?",
    "오픈클로 도와줘",
    "오픈클로 지금 처리 중이야?",
    "오픈클로 세션 목록 알려줘",
    "오픈클로, 기다리는 작업 보여줘",
    "오픈클로 작업하다 멈췄어?",
    "오픈클로, 누가 응답을 기다려?",
    "오픈클로 대기열 보여줘",
)
bn = (
    "오픈 채팅 해봤어?",
    "오픈 플랫폼을 소개합니다",
    "오픈 크롬에서 검색해",
    "오픈 소스 라이선스",
    "오픈 클럽으로 와",
    "오븐을 꺼놨어",
    "오픈 크리에이터",
    "어플 클릭",
    "오픈클라우드 가격이 궁금해",
    "클로드 코드를 시작할까?",
    "오픈 글로브",
    "오픈 클래스 등록해",
    "오픈 클리닉",
    "오픈 케이스",
    "오픈 크로스",
    "오픈 플로를 써봐",
    "오늘 오후 스케줄을 확인해",
    "창문 열어봐",
    "세션 다 끝났지?",
    "뭐라고 했어?",
)

if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("out", type=Path)
    out = args.parse_args().out
    out.mkdir(parents=True, exist_ok=True)
    for name, rows, rates in (("p", p, (148, 185, 222)), ("n", n, (155, 205)),
                              ("bp", bp, (158, 197, 229)), ("bn", bn, (161, 211))):
        for rate in rates:
            for i, phrase in enumerate(rows):
                path = out / f"{name}_{i}_{rate}.wav"
                if path.exists():
                    raise FileExistsError(path)
                subprocess.run(["say", "-v", "Yuna", "-r", str(rate), "-o", str(path),
                                "--data-format=LEI16@16000", phrase], check=True, timeout=120)
