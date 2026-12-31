import assert from 'node:assert/strict';
import { it } from 'node:test';
import { LanguageDescription } from '@codemirror/language';
import { highlightTree, classHighlighter } from '@lezer/highlight';
import { LANGS } from '../src/client/languages.ts';

const find = (name: string) => LanguageDescription.matchLanguageName(LANGS, name, false);

// Only true or false goes to assert: printing a whole language on a failure takes gigabytes.
it('loads a language only when it is needed', async () => {
  const go = find('go');
  assert.ok(go && !go.support);
  await go.load();
  assert.ok(go.support);
  assert.ok(!find('rust')?.support && find('nothing') === null);
});

it('colors code in the editor by the name after the backticks', async () => {
  const code: [string[], string][] = [
    [['go', 'golang'], 'return "a"'], [['rust', 'rs'], 'fn main() { return; }'], [['java', 'jsp'], 'class A { int b = 1; }'],
    [['php'], '$a = "b"; return $a;'], [['php'], '<?php\n$a = "b"; return $a;'],
    [['cpp', 'cc', 'c++', 'h++', 'hpp', 'hh', 'hxx', 'cxx'], 'int main() { return 0; }'], [['bash', 'sh', 'shell', 'zsh'], 'if true; then echo "a"; fi'],
  ];
  for (const [names, text] of code) for (const name of names) {
    const language = find(name);
    assert.ok(language !== null, name);
    const { language: { parser } } = await language.load();
    let keywords = 0;
    highlightTree(parser.parse(text), classHighlighter, (_from, _to, classes) => { if (classes.includes('tok-keyword')) keywords++; });
    assert.ok(keywords, `${name}: ${text}`);
  }
});
