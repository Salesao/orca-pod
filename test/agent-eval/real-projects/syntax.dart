// Parse in memory, without resolving project dependencies or running project code.
import 'dart:convert';
import 'dart:io';
import 'package:analyzer/dart/analysis/utilities.dart';

Future<void> main() async {
  await for (final line in stdin.transform(utf8.decoder).transform(const LineSplitter())) {
    final source = jsonDecode(line) as String;
    final result = parseString(content: source, throwIfDiagnostics: false);
    stdout.writeln(result.errors.length);
  }
}
