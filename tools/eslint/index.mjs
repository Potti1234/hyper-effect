// Syntax-only rules. No project service or second TypeScript program per file.
const rule = (message, create) => ({ meta: { type: 'problem', schema: [], messages: { invalid: message } }, create })
const report = (context, node) => context.report({ node, messageId: 'invalid' })

function binding(context, id) {
  for (let scope = context.sourceCode.getScope(id); scope; scope = scope.upper) {
    const variable = scope.set.get(id.name)
    if (variable) return variable.defs[0]
  }
}

function member(node) {
  if (node.type !== 'MemberExpression') return undefined
  return node.computed ? node.property.value : node.property.name
}

const lazy = new Set([
  'acquireRelease', 'all', 'as', 'asVoid', 'async', 'catch', 'catchCause', 'catchTag', 'die',
  'fail', 'flatMap', 'forEach', 'forkChild', 'forkScoped', 'gen', 'ignore', 'log', 'logDebug',
  'logError', 'logInfo', 'logWarning', 'map', 'match', 'promise', 'provide', 'provideService',
  'retry', 'sleep', 'succeed', 'suspend', 'sync', 'tap', 'try', 'tryPromise', 'withSpan',
])

function effectCall(context, expr) {
  if (expr.type !== 'CallExpression') return false
  const callee = expr.callee
  const name = member(callee)
  const id = name ? callee.object : callee
  if (id.type !== 'Identifier') return false
  const def = binding(context, id)
  if (def?.type !== 'ImportBinding') return false
  const source = def.parent.source.value
  if (source === 'effect') return def.node.imported?.name === 'Effect' && lazy.has(name)
  if (source !== 'effect/Effect') return false
  return def.node.type === 'ImportNamespaceSpecifier' ? lazy.has(name) : lazy.has(def.node.imported?.name)
}

const discarded = rule('This Effect is discarded. Return it, compose it or yield* it in Effect.gen.', context => ({
  ExpressionStatement(node) {
    let expr = node.expression
    if (expr.type === 'UnaryExpression' && expr.operator === 'void') expr = expr.argument
    if (effectCall(context, expr)) report(context, expr)
  },
}))

const uncheckedJson = rule('Decode parsed JSON with a schema or narrow it before use.', context => {
  function check(node) {
    if (node.typeAnnotation.type === 'TSUnknownKeyword') return
    const expr = node.expression
    if (expr.type !== 'CallExpression' || member(expr.callee) !== 'parse') return
    const receiver = expr.callee.object
    if (receiver.name === 'JSON' && !binding(context, receiver)) report(context, node)
  }
  return { TSAsExpression: check, TSTypeAssertion: check }
})

const ambient = rule('Pass time, random values and fetched data into the view through the model.', context => {
  const viewFile = /[\\/]view[\\/]|[\\/]view\.tsx?$/.test(context.filename)
  const rendered = node => viewFile || context.sourceCode.getAncestors(node).some(parent => {
    const name = parent.type === 'Property' ? parent.key.name ?? parent.key.value
      : parent.type === 'VariableDeclarator' || parent.type === 'FunctionDeclaration' ? parent.id?.name : undefined
    return name && /^(view|render)([A-Z]|$)/.test(name)
  })
  function check(node) {
    const callee = node.callee
    const receiver = callee.type === 'MemberExpression' ? callee.object : callee
    if (receiver.type !== 'Identifier') return
    const method = member(callee)
    const io = (receiver.name === 'Date' && (method === 'now' || (!method && (node.type !== 'NewExpression' || !node.arguments.length))))
      || (receiver.name === 'Math' && method === 'random')
      || (receiver.name === 'fetch' && !method)
    if (io && !binding(context, receiver) && rendered(node)) report(context, node)
  }
  return { CallExpression: check, NewExpression: check }
})

export const rules = {
  'no-discarded-effect': discarded,
  'no-unchecked-json': uncheckedJson,
  'no-ambient-view-io': ambient,
}

export const serverRules = {
  plugins: { hyper: { rules } },
  rules: Object.fromEntries(Object.keys(rules).map(name => ['hyper/' + name, 'error'])),
}
