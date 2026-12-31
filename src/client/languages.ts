import { LanguageDescription, LanguageSupport, StreamLanguage } from '@codemirror/language';

// The languages with colors in the editor. Each one is loaded when a page needs it.
const lang = (name: string, alias: string[], load: () => Promise<LanguageSupport>) => LanguageDescription.of({ name, alias, load });
const js = (c: object) => () => import('@codemirror/lang-javascript').then((m) => m.javascript(c));
export const LANGS = [
  lang('javascript', ['js', 'jsx', 'mjs'], js({ jsx: true })), lang('typescript', ['ts', 'tsx'], js({ jsx: true, typescript: true })),
  lang('json', [], () => import('@codemirror/lang-json').then((m) => m.json())), lang('python', ['py'], () => import('@codemirror/lang-python').then((m) => m.python())),
  lang('html', ['xml', 'vue', 'svelte'], () => import('@codemirror/lang-html').then((m) => m.html())), lang('css', ['scss'], () => import('@codemirror/lang-css').then((m) => m.css())),
  lang('sql', [], () => import('@codemirror/lang-sql').then((m) => m.sql())), lang('yaml', ['yml'], () => import('@codemirror/lang-yaml').then((m) => m.yaml())),
  lang('go', ['golang'], () => import('@codemirror/lang-go').then((m) => m.go())), lang('rust', ['rs'], () => import('@codemirror/lang-rust').then((m) => m.rust())),
  lang('java', ['jsp'], () => import('@codemirror/lang-java').then((m) => m.java())),
  // plain: colors also when the code does not start with <?php, as on a finished page.
  lang('php', [], () => import('@codemirror/lang-php').then((m) => m.php({ plain: true }))),
  lang('cpp', ['cc', 'c++', 'h++', 'hpp', 'hh', 'hxx', 'cxx'], () => import('@codemirror/lang-cpp').then((m) => m.cpp())),
  lang('bash', ['sh', 'shell', 'zsh'], () => import('@codemirror/legacy-modes/mode/shell').then((m) => new LanguageSupport(StreamLanguage.define(m.shell)))),
];
