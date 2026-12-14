import unittest
from unittest.mock import Mock
import subprocess, sys
from agent import validate, execute

class AgentTests(unittest.TestCase):
    def test_screenshot_validation(self):
        self.assertEqual(validate({'type':'screenshot'}), 'screenshot')
    def test_click_validation(self):
        self.assertEqual(validate({'type':'click','x':10,'y':20}), 'click')
    def test_invalid(self):
        for action in [None, [], {}, {'type':'shell'}, {'type':'screenshot','extra':1}, *[{'type':'click','x':x,'y':0} for x in [-1,16385,True,1.5,'1']]]:
            with self.subTest(action=action), self.assertRaises(ValueError):
                validate(action)
    def test_denied(self):
        backend = Mock()
        self.assertFalse(execute({'type':'screenshot'},backend,lambda _:False,'out.png'))
        self.assertEqual(backend.mock_calls, [])
    def test_click(self):
        backend = Mock()
        backend.onScreen.return_value = True
        self.assertTrue(execute({'type':'click','x':10,'y':20},backend,lambda _:True,'out.png'))
        backend.click.assert_called_once_with(10,20)
        self.assertIs(backend.FAILSAFE, True)
    def test_outside(self):
        backend = Mock()
        backend.onScreen.return_value = False
        with self.assertRaises(ValueError):
            execute({'type':'click','x':10,'y':20},backend,lambda _:True,'out.png')
        backend.click.assert_not_called()
    def test_capture(self):
        backend = Mock()
        self.assertTrue(execute({'type':'screenshot'},backend,lambda _:True,'out.png'))
        backend.screenshot.return_value.save.assert_called_once_with('out.png')
    def test_dry_run(self):
        result = subprocess.run([sys.executable,'agent.py','{"type":"screenshot"}'],capture_output=True,text=True,check=True)
        self.assertIn('Dry run: screenshot',result.stdout)

if __name__ == '__main__':
    unittest.main()
