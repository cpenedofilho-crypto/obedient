"""Local, opt-in computer-use prototype. No remote listener."""
import argparse
import json
from pathlib import Path

def validate(action):
    if not isinstance(action, dict):
        raise ValueError("Expected object")
    kind = action.get("type")
    if kind == "screenshot" and set(action) == {"type"}:
        return kind
    if kind == "click" and set(action) == {"type", "x", "y"}:
        if all(type(action[k]) is int and 0 <= action[k] <= 16384 for k in ("x", "y")):
            return kind
    raise ValueError("Unsupported action")

def execute(action, backend, approve, output):
    kind = validate(action)
    if not approve(kind):
        return False
    backend.FAILSAFE = True
    if kind == "screenshot":
        backend.screenshot().save(output)
    else:
        x, y = action["x"], action["y"]
        if not backend.onScreen(x, y):
            raise ValueError("Outside screen")
        backend.click(x, y)
    return True

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", help="JSON action")
    parser.add_argument("--execute", action="store_true")
    args = parser.parse_args()
    action = json.loads(args.action)
    kind = validate(action)
    if not args.execute:
        print("Dry run:", kind)
        return
    import pyautogui
    output = Path.cwd() / "obedient-screenshot.png"
    if kind == "screenshot" and output.exists():
        raise FileExistsError(output)
    execute(action, pyautogui, lambda k: input(f"Approve {k}? [yes/no] ") == "yes", output)

if __name__ == "__main__":
    main()
