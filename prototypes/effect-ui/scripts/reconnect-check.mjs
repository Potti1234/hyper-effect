/* Stream drops and lost sessions.

     node scripts/reconnect-check.mjs [baseUrl]

   A dropped stream must reconnect to the same session with its state; a
   lost session (server restart) must reload into a new one that works. */
import { chromium } from 'playwright'

const base = process.argv[2] ?? 'http://localhost:4310'
const browser = await chromium.launch()
const context = await browser.newContext()
const errors = []
const page = await context.newPage()
page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
let streams = 0
page.on('request', r => {
  if (new URL(r.url()).pathname.endsWith('/stream')) streams++
})
await page.goto(base)
await page.waitForFunction(() => window.__eui !== undefined)
const sessionId = () => page.evaluate(() => document.querySelector('meta[name="eui-endpoint"]').content.split('/')[2])
const count = async () => Number((await page.getByTestId('count').textContent()).replace(/\D/g, ''))

const results = []
const step = async (name, run) => {
  const startedAt = Date.now()
  try {
    const detail = await run()
    results.push({ name, ok: true, ms: Date.now() - startedAt, detail })
  } catch (error) {
    results.push({ name, ok: false, ms: Date.now() - startedAt, detail: String(error.message ?? error).split('\n')[0] })
  }
}

await step('dropped stream: same session, draft and open dialog kept, still live', async () => {
  const id = await sessionId()
  await page.getByRole('button', { name: 'Add a note' }).click()
  const input = page.getByRole('textbox', { name: 'Note' })
  await input.waitFor()
  await input.fill('kept across a drop')
  await page.waitForTimeout(200)
  const before = streams
  await fetch(`${base}/debug/drop/${id}`)
  for (let i = 0; i < 100 && streams === before; i++) await page.waitForTimeout(50)
  if (streams === before) throw new Error('no reconnect')
  await page.waitForTimeout(300)
  if ((await sessionId()) !== id) throw new Error('session changed')
  const draft = await input.inputValue()
  if (draft !== 'kept across a drop') throw new Error(`draft "${draft}"`)
  if (!(await page.getByRole('dialog').isVisible())) throw new Error('dialog closed')
  await page.keyboard.press('Escape')
  const at = await count()
  await page.getByRole('button', { name: 'Increment' }).click()
  await page.getByTestId('count').filter({ hasText: `Count: ${at + 1}` }).waitFor({ timeout: 3000 })
  return `reconnected after ${streams - before} stream request(s); count ${at} -> ${at + 1}`
})

await step('restart from snapshot: same session id, draft and open dialog restored, still live', async () => {
  const id = await sessionId()
  await page.getByRole('button', { name: 'Add a note' }).click()
  const input = page.getByRole('textbox', { name: 'Note' })
  await input.waitFor()
  await input.fill('kept across a restart')
  await page.waitForTimeout(200)
  const before = streams
  await fetch(`${base}/debug/restart/${id}`)
  for (let i = 0; i < 100 && streams === before; i++) await page.waitForTimeout(50)
  if (streams === before) throw new Error('no reconnect')
  await page.waitForTimeout(400)
  if ((await sessionId()) !== id) throw new Error('session changed')
  const draft = await input.inputValue()
  if (draft !== 'kept across a restart') throw new Error(`draft "${draft}"`)
  if (!(await page.getByRole('dialog').isVisible())) throw new Error('dialog closed')
  await input.fill('kept across a restart, edited')
  await page.keyboard.press('Enter')
  await page.getByTestId('notes').getByText('kept across a restart, edited').waitFor({ timeout: 3000 })
  const at = await count()
  await page.getByRole('button', { name: 'Increment' }).click()
  await page.getByTestId('count').filter({ hasText: `Count: ${at + 1}` }).waitFor({ timeout: 3000 })
  return `restored; submitted the edited draft; count ${at} -> ${at + 1}`
})

await step('lost session: the page reloads into a new session that works', async () => {
  const id = await sessionId()
  await fetch(`${base}/debug/forget/${id}`)
  await page.waitForFunction(old => document.querySelector('meta[name="eui-endpoint"]')?.content.split('/')[2] !== old, id, { timeout: 10000 })
  await page.waitForFunction(() => window.__eui !== undefined)
  const at = await count()
  await page.getByRole('button', { name: 'Increment' }).click()
  await page.getByTestId('count').filter({ hasText: `Count: ${at + 1}` }).waitFor({ timeout: 3000 })
  return `new session ${(await sessionId()).slice(0, 8)}; count ${at} -> ${at + 1}`
})

console.log(`\n${base}/ reconnects\n`)
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.ms} ms)\n      ${r.detail}`)
console.log(`page errors: ${errors.length}`)
for (const e of errors.slice(0, 5)) console.log(`  ${e.slice(0, 300)}`)
await browser.close()
process.exit(results.every(r => r.ok) ? 0 : 1)
