# Isolated CrewAI runtime

Use a dedicated Python environment and install a reviewed, pinned CrewAI release before homologation. Run `python -m unittest discover -s packages/embedded-finance/crew_runtime` for dependency-free validation tests. The entry point reads one JSON scenario from stdin and returns one JSON label on stdout. It requires a configured CrewAI model; credentials must be injected externally. No tools, customer data or financial transactions are permitted. Model execution and dependency review remain unverified. Do not expose this process publicly.
