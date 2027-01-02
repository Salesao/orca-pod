"""Small synthetic checks for the offline exercise. No application or model required."""
import tempfile
import unittest
from pathlib import Path

from assemble import assemble, extract


class AssembleTest(unittest.TestCase):
    def test_refuses_unrelated_declarations(self):
        for text in ("void f() {", "void g() {}", "void f() {} void g() {}", "void f() {}\nexplanation"):
            with self.subTest(text=text), self.assertRaises(ValueError):
                extract(text, "void f()")

    def test_only_parent_call_is_rewired(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            source, dest = path / "src", path / "out"
            source.mkdir()
            (source / "a.dart").write_text("int a() => 5;\n")
            caller = "int b() { return a(); }\n"
            (source / "b.dart").write_text(caller)
            slot = dict(index=0, signature="int foo()", start=None, end=None, wiring="", pre="", indent="")
            other = dict(slot, index=1, signature="int bar()", start="int b", end="int b",
                         wiring=["return a();", "return bar();"])
            files = ["a.dart", "b.dart"]
            calls = {"0": {"answer": "```dart\nint foo() { return 1; }\n```"},
                     "1": {"answer": "int bar() { return a(); }"}}
            hashes = assemble(source, dict(files=files, slots=[slot, other]), calls, dest)
            self.assertEqual(list(hashes), files)
            self.assertEqual((source / "b.dart").read_text(), caller)
            self.assertEqual((dest / "b.dart").read_text(),
                             "int bar() { return a(); }\n\nint b() { return bar(); }\n")
            self.assertNotIn("```", (dest / "a.dart").read_text())

    def test_rejects_repeated_files_and_path_escape(self):
        with tempfile.TemporaryDirectory() as temp:
            src = Path(temp) / "src"
            src.mkdir()
            for files in (["a", "a"], ["a", "../b"]):
                with self.assertRaises(AssertionError):
                    assemble(src, dict(files=files, slots=[]), {}, Path(temp) / "out")


if __name__ == "__main__":
    unittest.main()
