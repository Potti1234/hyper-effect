/* Drives /kitchen in Chromium and reports what works.

     node scripts/kitchen-check.mjs [baseUrl]

   Each step records pass or fail and the run goes on, so one broken
   component doesn't hide the rest. Playwright comes from the repository
   root's node_modules. */
import { chromium } from 'playwright'

const base = process.argv[2] ?? 'http://localhost:4310'
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
const errors = []
page.on('console', message => {
  if (message.type() === 'error' || message.type() === 'warning') errors.push(`${message.type()}: ${message.text()}`)
})
page.on('pageerror', error => errors.push(`pageerror: ${error.message}`))

const results = []
const step = async (name, run) => {
  const startedAt = Date.now()
  try {
    const detail = await run()
    results.push({ name, ok: true, ms: Date.now() - startedAt, detail })
  } catch (error) {
    results.push({ name, ok: false, ms: Date.now() - startedAt, detail: String(error.message ?? error).split('\n')[0] })
    await page.keyboard.press('Escape').catch(() => {})
  }
}
const reports = async () => JSON.parse((await page.getByTestId('reports').textContent()) || '{}')
const until = async (predicate, what, timeout = 3000) => {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await predicate()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await page.waitForTimeout(25)
  }
}
/** A report under `key` or `key:Tag` whose `Tag value` matches. */
const reported = (key, pattern) =>
  until(async () => {
    for (const [name, value] of Object.entries(await reports())) {
      if (name !== key && !name.startsWith(`${key}:`)) continue
      const line = `${name.slice(key.length + 1)} ${value}`
      if (pattern.test(line)) return line
    }
    return undefined
  }, `${key} ~ ${pattern}`)
const activeText = () => page.evaluate(() => document.activeElement?.textContent?.trim() ?? '')
const posted = async () => {
  const stats = await (await fetch(`${base}/stats`)).json()
  const id = await page.evaluate(() => document.querySelector('meta[name="eui-endpoint"]').content.split('/')[2])
  return stats.find(s => s.id === id)?.posted ?? {}
}

await page.goto(`${base}/kitchen`)
await page.waitForFunction(() => window.__eui !== undefined)
await page.waitForTimeout(300)

await step('menu: open, ArrowDown twice, Enter picks', async () => {
  const trigger = page.getByRole('button', { name: 'Actions' })
  await trigger.click()
  await page.getByRole('menu').waitFor()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  const value = await reported('menu', /Picked/)
  await until(async () => (await page.getByRole('menu').count()) === 0 || !(await page.getByRole('menu').isVisible()), 'menu closed')
  return `${value}; focus on "${await activeText()}"`
})

await step('menu: pointer hover traffic over 4 items', async () => {
  const before = await posted()
  await page.getByRole('button', { name: 'Actions' }).click()
  await page.getByRole('menu').waitFor()
  const items = page.getByRole('menuitem')
  const count = await items.count()
  for (let i = 0; i < count; i++) {
    const box = await items.nth(i).boundingBox()
    for (let x = 0; x < 5; x++) await page.mouse.move(box.x + 10 + x * 8, box.y + box.height / 2)
  }
  await page.waitForTimeout(300)
  const after = await posted()
  await page.keyboard.press('Escape')
  const diff = Object.fromEntries(Object.entries(after).map(([k, v]) => [k, v - (before[k] ?? 0)]).filter(([, v]) => v > 0))
  return `${count} items, 20 mouse moves -> posted ${JSON.stringify(diff)}`
})

await step('combobox: type "da", ArrowDown, Enter', async () => {
  const input = page.getByRole('combobox', { name: 'Framework' })
  await input.click()
  await input.pressSequentially('da', { delay: 30 })
  await page.getByRole('option', { name: 'Datastar' }).waitFor()
  const typed = await input.inputValue()
  const options = await page.getByRole('option').allTextContents()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  const value = await reported('combobox', /Datastar/)
  return `typed "${typed}", options ${JSON.stringify(options)}; ${value}; input now "${await input.inputValue()}"`
})

await step('tooltip: hover shows, leave hides', async () => {
  await page.getByTestId('tooltip-trigger').hover()
  const tip = page.getByRole('tooltip')
  await tip.waitFor({ timeout: 3000 })
  const text = await tip.textContent()
  await page.mouse.move(5, 5)
  await until(async () => !(await tip.isVisible().catch(() => false)), 'tooltip hidden')
  return `"${text}"`
})

await step('popover: click opens, Escape closes and returns focus', async () => {
  const trigger = page.getByTestId('popover-trigger')
  await trigger.click()
  await page.getByText('Popover content').waitFor()
  await page.keyboard.press('Escape')
  await until(async () => !(await page.getByText('Popover content').isVisible()), 'popover hidden')
  return `focus on "${await activeText()}"`
})

await step('tabs: click Two, ArrowRight to Three', async () => {
  await page.getByRole('tab', { name: 'Two' }).click()
  await page.getByText('Second panel').waitFor()
  await page.keyboard.press('ArrowRight')
  await page.getByText('Third panel').waitFor()
  return `selected "${await page.getByRole('tab', { selected: true }).textContent()}", focus "${await activeText()}"`
})

await step('accordion: open B', async () => {
  await page.getByRole('button', { name: 'Question B' }).click()
  await page.getByText('Answer B').waitFor()
  return 'Answer B visible'
})

await step('checkbox and switch', async () => {
  await page.getByRole('checkbox', { name: 'I agree' }).click()
  const checkbox = await reported('checkbox', /true/)
  await page.getByRole('switch', { name: 'Notify me' }).click()
  const toggled = await reported('switch', /true/)
  return `${checkbox} | ${toggled}`
})

await step('radio: click Large, ArrowUp to Medium', async () => {
  await page.getByRole('radio', { name: 'Large' }).click()
  await reported('radio', /"l"/)
  await page.keyboard.press('ArrowUp')
  return await reported('radio', /"m"/)
})

await step('number input: ArrowUp twice, then type 7', async () => {
  const input = page.getByRole('textbox', { name: 'Quantity' }).or(page.getByRole('spinbutton', { name: 'Quantity' }))
  await input.click()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  const stepped = await reported('number', /3/)
  await input.fill('7')
  await page.keyboard.press('Tab')
  return `${stepped} | ${await reported('number', /7/)}`
})

await step('slider: drag and ArrowRight', async () => {
  // The range input is visually hidden; the pointer is tracked on the control.
  const thumb = page.getByRole('slider', { name: 'Volume' })
  await page.locator('[data-slot="slider-control"]').scrollIntoViewIfNeeded()
  const box = await page.locator('[data-slot="slider-thumb"]').boundingBox()
  const before = await posted()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  for (let i = 1; i <= 20; i++) await page.mouse.move(box.x + box.width / 2 + i * 6, box.y + box.height / 2)
  await page.mouse.up()
  const dragged = await reported('slider', /Committed|Moved/)
  const after = await posted()
  await thumb.focus()
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(200)
  const value = await thumb.getAttribute('aria-valuenow')
  const pointer = Object.fromEntries(Object.entries(after).map(([k, v]) => [k, v - (before[k] ?? 0)]).filter(([, v]) => v > 0))
  return `${dragged}; aria-valuenow ${value}; drag posted ${JSON.stringify(pointer)}`
})

await step('textarea: Enter counts without newline, Shift+Enter adds a line', async () => {
  const area = page.getByTestId('plain-textarea')
  await area.click()
  await area.pressSequentially('ab', { delay: 20 })
  await page.keyboard.press('Enter')
  await page.getByText('Enters: 1').waitFor()
  await page.keyboard.press('Shift+Enter')
  await area.pressSequentially('c', { delay: 20 })
  await page.waitForTimeout(300)
  const value = await area.inputValue()
  const enters = await page.getByTestId('enters').textContent()
  if (value !== 'ab\nc') throw new Error(`value ${JSON.stringify(value)}, ${enters}`)
  return `${JSON.stringify(value)}, ${enters}`
})

await step('date picker: open, pick the 15th', async () => {
  await page.getByRole('button', { name: /Due date/ }).first().click()
  const day = page.getByRole('gridcell', { name: /15/ }).or(page.getByRole('button', { name: /15/ })).first()
  await day.waitFor({ timeout: 3000 })
  await day.click()
  return await reported('date', /-15/)
})

const final = await posted()
console.log(`\n${base}/kitchen\n`)
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.ms} ms)\n      ${r.detail}`)
console.log(`\nposted in total: ${JSON.stringify(final)}`)
console.log(`console errors/warnings: ${errors.length}`)
for (const e of [...new Set(errors)].slice(0, 15)) console.log(`  ${e.slice(0, 300)}`)
await browser.close()
process.exit(results.every(r => r.ok) ? 0 : 1)
