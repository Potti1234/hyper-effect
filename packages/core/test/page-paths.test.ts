import { assert, it } from '@effect/vitest'
import { compilePaths } from '../src/page'

it('matches page aliases in registration order and decodes each captured segment once', () => {
  const match = compilePaths(['/', '/project/:key', '/project/all', '/project/:key/:tab', '/issue/:id'])
  assert.deepStrictEqual(match('/'), {})
  assert.deepStrictEqual(match('//project/all/'), { key: 'all' })
  assert.deepStrictEqual(match('/project/a%2Fb/c%2520d'), { key: 'a/b', tab: 'c%20d' })
  assert.deepStrictEqual(match('/issue/1'), { id: '1' })
  assert.isUndefined(match('/missing/1'))
  assert.isUndefined(match('/project'))
  assert.isUndefined(match('/project/a/b/c'))
})

it('stops at the first literal match without evaluating later captures', () => {
  const match = compilePaths(['/a/%', '/a/:id'])
  assert.deepStrictEqual(match('/a/%'), {})
  assert.deepStrictEqual(match('/a/hello'), { id: 'hello' })
})
