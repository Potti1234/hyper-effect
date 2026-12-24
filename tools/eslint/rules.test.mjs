import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { serverRules } from './index.mjs'

const verify = (text, filename = 'src/page.ts') => new Linter().verify(text, {
  ...serverRules, files: ['**/*.ts'], languageOptions: { parser: tseslint.parser }
}, { filename }).map(d => d.ruleId)

test('unconsumed lazy Effects, including aliased imports', () => {
  const src = "import {Effect as E} from 'effect'; E.fail('x'); void E.sync(save); E.runPromise(job); function safe(E) { E.fail() }"
  assert.deepEqual(verify(src), ['hyper/no-discarded-effect','hyper/no-discarded-effect'])
  assert.deepEqual(verify("import * as E from 'effect/Effect'; E.log('x')"), ['hyper/no-discarded-effect'])
  assert.deepEqual(verify("import {fail as f} from 'effect/Effect'; f('x')"), ['hyper/no-discarded-effect'])
  assert.deepEqual(verify("import {Effect} from 'effect'; const job = Effect.gen(function*(){ yield* Effect.log('x') })"), [])
})

test('JSON casts require validation while unknown is permitted', () => {
  assert.deepEqual(verify('const x = JSON.parse(text) as User'), ['hyper/no-unchecked-json'])
  assert.deepEqual(verify('const x = <User>JSON.parse(text)'), ['hyper/no-unchecked-json'])
  assert.deepEqual(verify('const y = JSON.parse(text) as unknown; const z = decode(y)'), [])
  assert.deepEqual(verify('function f(JSON) {return JSON.parse(text) as User}'), [])
})

test('view code uses model inputs and respects local bindings', () => {
  assert.deepEqual(verify('const ui = {view: () => Date.now() + Math.random()}'), ['hyper/no-ambient-view-io','hyper/no-ambient-view-io'])
  assert.deepEqual(verify('const renderRow = () => fetch(url)'), ['hyper/no-ambient-view-io'])
  assert.deepEqual(verify('const x = new Date()', 'src/view/row.ts'), ['hyper/no-ambient-view-io'])
  assert.deepEqual(verify('function view(Date) {return Date.now()}'), [])
  assert.deepEqual(verify('function view() {return new Date(model.at)}; const request = fetch(url)'), [])
})
