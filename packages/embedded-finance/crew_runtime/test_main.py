import unittest
from main import validate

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

if __name__ == "__main__":
    unittest.main()
