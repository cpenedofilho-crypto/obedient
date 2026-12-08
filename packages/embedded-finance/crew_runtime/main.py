"""Isolated, simulation-only CrewAI entry point. No tools or transaction APIs."""
import json
import sys

def validate(data):
    if not isinstance(data, dict) or set(data) != {"currency", "gap", "simulation"}:
        raise ValueError("Invalid scenario")
    if data["currency"] != "BRL" or data["simulation"] is not True or type(data["gap"]) is not int or not 0 <= data["gap"] <= 9007199254740991:
        raise ValueError("Invalid scenario")
    return data["gap"]

def run(data):
    gap = validate(data)
    from crewai import Agent, Crew, Task, Process
    agent = Agent(role="Simulation reviewer", goal="Classify a fictional cash reserve gap", backstory="Reviews fictional aggregate data only.", allow_delegation=False, verbose=False, tools=[])
    task = Task(description=f"Fictional BRL cent reserve gap: {gap}. Return review_cash_flow if positive, otherwise maintain_reserve. Return only the exact label.", expected_output="One exact label: review_cash_flow or maintain_reserve", agent=agent)
    result = Crew(agents=[agent], tasks=[task], process=Process.sequential, verbose=False, memory=False).kickoff()
    label = result.raw.strip()
    expected = "review_cash_flow" if gap else "maintain_reserve"
    if label != expected:
        raise ValueError("Unexpected recommendation")
    return label

if __name__ == "__main__":
    try:
        raw = sys.stdin.buffer.read(4097)
        if len(raw) > 4096:
            raise ValueError("Scenario exceeds input limit")
        data = json.loads(raw)
        # CrewAI may emit logs; reserve stdout for the final JSON response.
        from contextlib import redirect_stdout
        with redirect_stdout(sys.stderr):
            result = run(data)
        print(json.dumps(result))
    except Exception:
        print("Simulation failed", file=sys.stderr)
        sys.exit(1)
