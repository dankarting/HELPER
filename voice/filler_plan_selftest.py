# Offline. What the caller hears while HELPER works: one short beat, one different "still on it", never more,
# and nothing after the point where the server hands the answer to WhatsApp.
import ast
import json
import os
import random

HERE = os.path.dirname(os.path.abspath(__file__))
NAMES = {"FILLER_AFTER", "FILLERS", "FILLER_AGAIN", "STILL_WORKING", "HANDOFF_AFTER"}


def load(env):
    with open(os.path.join(HERE, "agent.py"), encoding="utf-8") as f:
        tree = ast.parse(f.read())
    keep = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in {"_seconds", "filler_plan"}]
    keep += [n for n in tree.body if isinstance(n, ast.Assign) and any(getattr(t, "id", "") in NAMES for t in n.targets)]
    keep.sort(key=lambda n: n.lineno)
    old = dict(os.environ)
    os.environ.update(env)
    try:
        scope = {"os": os, "random": random}
        exec(compile(ast.Module(body=keep, type_ignores=[]), "agent.py", "exec"), scope)
    finally:
        os.environ.clear()
        os.environ.update(old)
    return scope


def main():
    out = {}
    s = load({})
    plan = s["filler_plan"]()
    out["default_len"] = len(plan)
    out["first_wait"] = plan[0][1]
    out["second_wait"] = plan[1][1]
    out["different"] = plan[0][0] != plan[1][0]
    out["handoff"] = s["HANDOFF_AFTER"]
    out["off"] = len(load({"LIVE_VOICE_FILLER_AFTER": "0"})["filler_plan"]())
    out["late_again"] = len(load({"LIVE_VOICE_FILLER_AGAIN": "30", "LIVE_VOICE_HANDOFF_AFTER": "20"})["filler_plan"]())
    print(json.dumps(out))


main()
