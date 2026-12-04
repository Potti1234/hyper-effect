// Copies crease Effect UI components into an app, with every module they
// import relatively (behaviors, helpers, CSS).
// Usage: node tools/crease/copy-effect-ui.mjs <crease effect-ui src> <app dir> <component...>
// Components are named as in src/ui (button, card, ...). Files land in
// <app dir>/ui and <app dir>/behaviors, keeping crease's layout.
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const [source, target, ...names] = process.argv.slice(2)
if (source === undefined || target === undefined || names.length === 0) {
  console.error('usage: copy-effect-ui.mjs <crease effect-ui src> <app dir> <component...>')
  process.exit(1)
}
const done = new Set()
const external = new Set()
const resolveImport = (from, spec) => {
  const base = resolve(dirname(from), spec)
  for (const candidate of [base, `${base}.ts`, join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return undefined
}
const visit = file => {
  if (done.has(file)) return
  done.add(file)
  const out = join(target, relative(source, file))
  mkdirSync(dirname(out), { recursive: true })
  copyFileSync(file, out)
  if (!file.endsWith('.ts')) return
  const text = readFileSync(file, 'utf8')
  for (const [, spec] of text.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)) {
    if (!spec.startsWith('.')) {
      external.add(spec)
      continue
    }
    const found = resolveImport(file, spec)
    if (found === undefined) console.warn(`not found: ${spec} from ${relative(source, file)}`)
    else visit(found)
  }
}
for (const name of names) visit(join(source, 'ui', `${name}.ts`))
console.log(`${done.size} files copied`)
console.log(`packages: ${[...external].sort().join(', ')}`)
