import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { analyzeImports, canonicalSpecifier, findCycles, mayImport, references } from '../scripts/check-imports.mjs'

function analyze(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'check-imports-'))
  try {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), text)
    }
    return analyzeImports(root, Object.keys(files).filter(file => !file.endsWith('.css')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('layers only depend on shared, and shared depends on nothing', () => {
  assert.equal(mayImport('electron/main.ts', 'shared/a.ts'), true)
  assert.equal(mayImport('src/a.ts', 'shared/a.ts'), true)
  assert.equal(mayImport('electron/main.ts', 'src/a.ts'), false)
  assert.equal(mayImport('src/a.ts', 'electron/main.ts'), false)
  assert.equal(mayImport('shared/a.ts', 'src/a.ts'), false)
  assert.equal(mayImport('shared/a.ts', 'package.json'), true)
  assert.equal(mayImport('tests/a.test.mts', 'electron/main.ts'), true)
})

test('each (from, to) pair has exactly one spelling', () => {
  assert.equal(canonicalSpecifier('electron/ipc/a.ts', 'shared/types/b.ts'), '#shared/types/b.ts')
  assert.equal(canonicalSpecifier('src/components/A.vue', 'src/utils/b.ts'), '#src/utils/b.ts')
  assert.equal(canonicalSpecifier('shared/types/a.ts', 'shared/utils/b.ts'), '../utils/b.ts')
  assert.equal(canonicalSpecifier('electron/a.ts', 'electron/b.ts'), './b.ts')
  assert.equal(canonicalSpecifier('tests/a.test.mts', 'src/b.ts'), '../src/b.ts')
})

test('references cover static, type, dynamic and re-exported imports, and vue scripts and styles', () => {
  const script = "import a from './a.ts'\nimport type { B } from './b.ts'\nexport { c } from './c.ts'\nvoid import('./d.ts')\n"
  const specifiers = ['./a.ts', './b.ts', './c.ts', './d.ts']
  assert.deepEqual(references('src/x.ts', script).map(({ specifier }) => specifier).sort(), specifiers)
  const vue = `<script setup lang="ts">\n${script}</script>\n<style scoped src="#src/x.css"></style>\n`
  const found = references('src/X.vue', vue)
  assert.deepEqual(found.map(({ specifier }) => specifier).sort(), ['#src/x.css', ...specifiers].sort())
  for (const { specifier, start } of found) assert.equal(vue.slice(start, start + specifier.length), specifier)
})

test('findCycles reports strongly connected files and nothing else', () => {
  const graph = new Map([['a', new Set(['b'])], ['b', new Set(['c'])], ['c', new Set(['b', 'd'])], ['d', new Set<string>()], ['e', new Set(['e'])]])
  assert.deepEqual(findCycles(graph), [['b', 'c'], ['e']])
})

test('analyzeImports reports direction, missing files, impure shared code and spelling', () => {
  const { problems, edits } = analyze({
    'shared/pure.ts': "import fs from 'node:fs'\nimport './gone.ts'\n",
    'shared/tokens.css': '',
    'electron/main.ts': "import '../src/view.ts'\nimport '../shared/pure'\nimport css from '#shared/tokens.css?raw'\n",
    'src/view.ts': '',
  })
  assert.deepEqual(problems, [
    'shared/pure.ts: shared 不能依賴套件或 Node 模組（node:fs）',
    'shared/pure.ts: 找不到 ./gone.ts',
    'electron/main.ts: electron 不能 import src/view.ts',
  ])
  assert.deepEqual(edits.map(({ specifier, expected }) => [specifier, expected]), [['../shared/pure', '#shared/pure.ts']])
})
