"""Real CrewAI orchestration; only the model boundary is simulated."""
import os
os.environ["CREWAI_DISABLE_TELEMETRY"] = "true"
os.environ["OTEL_SDK_DISABLED"] = "true"

import unittest
from unittest.mock import patch
from crewai import Agent, BaseLLM
from main import run


class LocalModel(BaseLLM):
    def __init__(self, label):
        super().__init__(model="local-simulation")
        self.label = label
        self.calls = 0

    def call(self, messages, tools=None, callbacks=None, available_functions=None, **kwargs):
        self.calls += 1
        return "Final Answer: " + self.label

    def supports_function_calling(self):
        return False


class RealCrewTests(unittest.TestCase):
    def test_real_orchestration(self):
        for gap, label in [(0, "maintain_reserve"), (160000, "review_cash_flow")]:
            with self.subTest(gap=gap):
                model = LocalModel(label)
                def build_agent(**kwargs):
                    return Agent(llm=model, **kwargs)
                with patch("crewai.Agent", side_effect=build_agent):
                    self.assertEqual(run({"currency": "BRL", "gap": gap, "simulation": True}), label)
                self.assertGreater(model.calls, 0)


if __name__ == "__main__":
    unittest.main()
