/* Drives / in two Chromium tabs: shared state, the crease Select and Dialog.

     node scripts/app-check.mjs [baseUrl]

   Playwright comes from the repository root's node_modules. */
import { chromium } from 'playwright'

const base = process.argv[2] ?? 'http://localhost:4310'
const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1000, height: 800 } })
const errors = []
const open = async () => {
  const page = await context.newPage()
  page.on('console', m => {
    if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`)
  })
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
  await page.goto(base)
  await page.waitForFunction(() => window.__eui !== undefined)
  return page
}
const a = await open()
const b = await open()
await a.getByText('2 tab(s) open').waitFor()

const results = []
const step = async (name, run) => {
  const startedAt = Date.now()
  try {
    const detail = await run()
    results.push({ name, ok: true, ms: Date.now() - startedAt, detail })
  } catch (error) {
    results.push({ name, ok: false, ms: Date.now() - startedAt, detail: String(error.message ?? error).split('\n')[0] })
    await a.keyboard.press('Escape').catch(() => {})
  }
}
/** Notes are shared and outlive a run: each run types its own text. */
const run = Date.now().toString(36).slice(-4)
const count = async page => Number((await page.getByTestId('count').textContent()).replace(/\D/g, ''))

await step('counter: five fast clicks reach the other tab', async () => {
  const before = await count(b)
  for (let i = 0; i < 5; i++) await a.getByRole('button', { name: 'Increment' }).click()
  await b.getByTestId('count').filter({ hasText: `Count: ${before + 5}` }).waitFor({ timeout: 3000 })
  return `count ${before} -> ${before + 5} in tab B`
})

await step('select: keyboard pick reaches the other tab', async () => {
  const trigger = a.getByRole('combobox', { name: 'Fruit' })
  await trigger.focus()
  await a.keyboard.press('Enter')
  await a.getByRole('listbox').waitFor()
  await a.keyboard.press('ArrowDown')
  await a.keyboard.press('ArrowDown')
  await a.keyboard.press('Enter')
  await a.getByRole('listbox').waitFor({ state: 'hidden' })
  const picked = (await a.getByTestId('fruit').textContent()).trim()
  await b.getByTestId('fruit').filter({ hasText: picked }).waitFor({ timeout: 3000 })
  const focus = await a.evaluate(() => document.activeElement?.getAttribute('role'))
  return `${picked}; focus back on ${focus}`
})

await step('dialog: type fast, Enter submits, note reaches the other tab', async () => {
  await a.getByRole('button', { name: 'Add a note' }).click()
  const input = a.getByRole('textbox', { name: 'Note' })
  await input.waitFor()
  await a.waitForFunction(() => document.activeElement?.getAttribute('name') === 'note', null, { timeout: 2000 }).catch(() => {})
  const text = `typed quickly over the wire ${run}`
  await input.pressSequentially(text, { delay: 5 })
  const typed = await input.inputValue()
  await a.keyboard.press('Enter')
  await b.getByTestId('notes').getByText(text).waitFor({ timeout: 3000 })
  if (typed !== text) throw new Error(`input held "${typed}"`)
  return `"${typed}" in tab B`
})

await step('dialog: typing right after the click lands in the field', async () => {
  // No wait for focus: the keys reach the trigger button first and are
  // held until the dialog's answer has moved focus into the field.
  await a.getByRole('button', { name: 'Add a note' }).click()
  const text = `no wait ${run}`
  await a.keyboard.type(text, { delay: 5 })
  const input = a.getByRole('textbox', { name: 'Note' })
  await a.waitForTimeout(400)
  const typed = await input.inputValue()
  await a.keyboard.press('Enter')
  if (typed !== text) throw new Error(`input held "${typed}"`)
  await b.getByTestId('notes').getByText(text).waitFor({ timeout: 3000 })
  return `"${typed}" in tab B`
})

await step('dialog: Escape closes and returns focus', async () => {
  await a.getByRole('button', { name: 'Add a note' }).click()
  await a.getByRole('dialog').waitFor()
  await a.keyboard.press('Escape')
  await a.getByRole('dialog').waitFor({ state: 'hidden' })
  return `focus on "${await a.evaluate(() => document.activeElement?.textContent?.trim())}"`
})

console.log(`\n${base}/ (two tabs)\n`)
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.ms} ms)\n      ${r.detail}`)
console.log(`console errors/warnings: ${errors.length}`)
for (const e of [...new Set(errors)].slice(0, 10)) console.log(`  ${e.slice(0, 300)}`)
await browser.close()
process.exit(results.every(r => r.ok) ? 0 : 1)
