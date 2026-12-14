// Screenshot of a plan: node scripts/dev/perf/shot.mjs <size> <out.png> [dev|prod] [select]
import { DEV, PROD, clickMachine, open, planLink, ready, wait } from './lib.mjs'
const [size = 'medium', out = 'shot.png', where = 'dev', select] = process.argv.slice(2)
const { browser, page } = await open(planLink(size, where === 'dev' ? DEV : PROD))
await ready(page, 2500)
if (select) {
  await clickMachine(page, 1)
  await wait(900)
}
await page.screenshot({ path: out })
console.log('errors:', page.errors.filter((e) => !e.includes('404')).slice(0, 5))
await browser.close()
