// Example performance test, and the template for new ones: what does selecting a machine cost?
//   node scripts/dev/perf/example-select.mjs [plan size: small|medium|large|huge|giant] [prod|dev]
import { DEV, PROD, clickMachine, measure, open, planLink, ready, report } from './lib.mjs'

const size = process.argv[2] ?? 'medium'
const origin = process.argv[3] === 'dev' ? DEV : PROD

const { browser, page, cdp } = await open(planLink(size, origin))
await ready(page)

// One warm-up, so the first-use cost (lazy code, icon downloads) does not land in the numbers.
await clickMachine(page, 0)

const results = []
for (let run = 0; run < 3; run++) {
  results.push(
    await measure(page, cdp, `select a machine, ${size} plan, run ${run + 1}`, async () => {
      await clickMachine(page, run + 1)
    }),
  )
}
report(results)
if (page.errors.length) console.log('page errors:', page.errors.slice(0, 5))
await browser.close()
