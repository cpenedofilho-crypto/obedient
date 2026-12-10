import unittest
from main import validate, run
from unittest.mock import patch, MagicMock
import sys
import types

class ValidationTests(unittest.TestCase):
    def test_valid(self):
        self.assertEqual(validate({"currency":"BRL","gap":160000,"simulation":True}),160000)
    def test_invalid(self):
        for gap in (-1, True, 1.5, 9007199254740992):
            with self.assertRaises(ValueError):
                validate({"currency":"BRL","gap":gap,"simulation":True})
    def test_extra_data(self):
        with self.assertRaises(ValueError):
            validate({"currency":"BRL","gap":0,"simulation":True,"customer":"example"})
    def test_real_mode(self):
        with self.assertRaises(ValueError):
            validate({"currency":"BRL","gap":0,"simulation":False})

class CrewContractTests(unittest.TestCase):
    def test_isolated_crew_contract(self):
        for gap, label in [(0, "maintain_reserve"), (160000, "review_cash_flow")]:
            with self.subTest(gap=gap):
                fake = types.ModuleType("crewai")
                fake.Agent = MagicMock()
                fake.Task = MagicMock()
                fake.Crew = MagicMock()
                fake.Process = types.SimpleNamespace(sequential="sequential")
                fake.Crew.return_value.kickoff.return_value.raw = label
                with patch.dict(sys.modules, {"crewai": fake}):
                    self.assertEqual(run({"currency":"BRL","gap":gap,"simulation":True}), label)
                self.assertEqual(fake.Agent.call_args.kwargs["tools"], [])
                self.assertFalse(fake.Agent.call_args.kwargs["allow_delegation"])
                self.assertFalse(fake.Crew.call_args.kwargs["memory"])
                fake.Crew.return_value.kickoff.return_value.raw = "transfer_money"
                with patch.dict(sys.modules, {"crewai": fake}):
                    with self.assertRaises(ValueError):
                        run({"currency":"BRL","gap":gap,"simulation":True})

class InputBoundaryTests(unittest.TestCase):
    def test_oversized_valid_json_prefix_is_rejected(self):
        import subprocess
        from pathlib import Path
        payload = b'{"currency":"BRL","gap":0,"simulation":true}'
        payload += b" " * (4096 - len(payload)) + b"x"
        result = subprocess.run(
            [sys.executable, str(Path(__file__).with_name("main.py"))],
            input=payload, capture_output=True, timeout=10,
        )
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, b"")
        self.assertEqual(result.stderr.strip(), b"Simulation failed")

    def test_invalid_json_fails_closed(self):
        import subprocess
        from pathlib import Path
        result = subprocess.run(
            [sys.executable, str(Path(__file__).with_name("main.py"))],
            input=b"{", capture_output=True, timeout=10,
        )
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, b"")

if __name__ == "__main__":
    unittest.main()
