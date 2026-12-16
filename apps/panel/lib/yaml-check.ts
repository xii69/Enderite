import { parseDocument } from 'yaml';

export interface YamlProblem { line: number; column: number; message: string }
/** Syntax problems in a YAML text with their positions; an empty list means it parses. Plugins cannot be checked beyond syntax: whether the keys make sense is up to the plugin. */
export function yamlProblems(text: string): YamlProblem[] {
  const doc = parseDocument(text, { prettyErrors: true });
  return doc.errors.map((e) => ({ line: e.linePos?.[0].line ?? 1, column: e.linePos?.[0].col ?? 1, message: e.message.split('\n')[0]!.replace(/ at line \d+, column \d+$/, '') }));
}
