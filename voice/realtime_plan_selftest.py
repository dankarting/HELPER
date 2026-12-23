# Offline. Which speech-to-speech engine a phone call uses (LIVE_VOICE_MODE=realtime).
# agent.py imports livekit at the top, so only the plan helpers are lifted out of it with ast.
import ast
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
WANTED = {"gemini_key", "realtime_plan"}


def load():
    with open(os.path.join(HERE, "agent.py"), encoding="utf-8") as f:
        tree = ast.parse(f.read())
    funcs = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in WANTED]
    assert {f.name for f in funcs} == WANTED, "realtime plan helpers missing from agent.py"
    scope = {"os": os, "REALTIME_MODEL": "openai/gpt-realtime-2.1-mini", "google_live": None}
    exec(compile(ast.Module(body=funcs, type_ignores=[]), "agent.py", "exec"), scope)
    return scope["realtime_plan"]


def main():
    plan = load()
    out = {
        "default": plan(),
        "openai": plan("openai/gpt-realtime-2.1-mini", "k", True),
        "gemini": plan("google/gemini-live-1", "k", True),
        "gemini_spaces": plan("  google/gemini-live-1 ", "k", True),
        "gemini_no_key": plan("google/gemini-live-1", "", True),
        "gemini_no_plugin": plan("google/gemini-live-1", "k", False),
        "gemini_no_name": plan("google/", "k", True),
    }
    assert out["default"] == ("inference", "openai/gpt-realtime-2.1-mini"), out
    assert out["openai"] == ("inference", "openai/gpt-realtime-2.1-mini"), out
    assert out["gemini"] == ("gemini", "gemini-live-1"), out
    assert out["gemini_spaces"] == ("gemini", "gemini-live-1"), out
    assert out["gemini_no_key"][0] is None and "GEMINI_API_KEY" in out["gemini_no_key"][1], out
    assert out["gemini_no_plugin"][0] is None, out
    assert out["gemini_no_name"][0] is None, out
    print(json.dumps({"ok": True, "checks": len(out)}))


if __name__ == "__main__":
    main()
