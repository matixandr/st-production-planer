// Final measurement of the item picker, recipe picker, tooltips and sidebar: BEFORE against AFTER.
//   node scripts/dev/perf/final-pickers.mjs
//   BEFORE_ORIGIN=http://127.0.0.1:3002 AFTER_ORIGIN=http://127.0.0.1:3003 node scripts/dev/perf/final-pickers.mjs
//
// Prints markdown tables and writes every raw number to .cache/perf-final/pickers.json.
//
// Method: each interaction runs on a fresh page, once per run, 3 runs. Each run the two builds
// swap order, and the sidebar columns rotate, so drift on a busy laptop hits both sides alike.
// Each interaction gets one unmeasured warm-up first. Only the interaction itself is inside
// measure(); setup (opening a picker, adding an item) is outside it.
//
// Sidebar columns (plan "giant", 457 machines):
//   before-old  BEFORE build, the plan as the old app itself built it (oldPlanLink, recipe loops)
//   before-new  BEFORE build, the current plan encoding (planLink)
//   after       AFTER build, the current plan encoding (planLink)
//
// Known limits, also written to the JSON where relevant:
//   - Sidebar re-render counts come from a React commit hook installed on the page. It walks the
//     fiber tree on every commit, as lib.mjs already does, so 7b's script time includes it on both
//     builds alike. Names are minified on production, so the count is the number of component
//     renders inside the sidebar <aside>, not a per-component breakdown.
//   - Step 4 reads the tooltip between mouse moves, which adds a few page calls inside that window.
//   - Step 5 uses "Stone Dust" (40 recipes, scrollable). "Rubber Pulp" has 820 recycling-only
//     recipes, but only 7 show by default, so it does not give a long list to scroll.
//   - Step 6 chooses a recipe once as warm-up and once measured, on the same picker.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { measure, median, oldPlanLink, open, planLink, ready, wait } from './lib.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const BEFORE = process.env.BEFORE_ORIGIN ?? 'http://127.0.0.1:3002'
const AFTER = process.env.AFTER_ORIGIN ?? 'http://127.0.0.1:3003'
const RUNS = 3
const QUERY = 'electric motor'
const RECIPE_ITEM = { search: 'stone dust', name: 'Stone Dust' }
const RACE_DELAYS = [0, 30, 500]
const RACE_TRIALS = 5
const PICK_TEXTS = ['Pick an item', 'Add item']
const OUT_DIR = path.join(ROOT, '.cache', 'perf-final')
const OUT = path.join(OUT_DIR, 'pickers.json')

const S = {
  open1a: '1a open item picker, empty site',
  open1b: '1b open item picker, large plan',
  scroll3: '3 scroll item grid 2 s, cursor over grid',
  hover4: '4 move across 20 item slots, tooltip follows',
  type2: '2 type "electric motor", 14 keys (total)',
  key2: (i) => `2 key ${String(i).padStart(2, '0')}`,
  recipe5a: '5a open recipe picker (Stone Dust)',
  recipe5b: '5b scroll recipe list 2 s',
  choose6: '6 choose a recipe (picker closes, graph updates)',
  side7a: '7a sidebar wheel scroll 2 s (giant plan)',
  side7b: '7b drag a machine node (sidebar re-renders, giant plan)',
}
const MAIN_STEPS = [S.open1a, S.open1b, S.scroll3, S.hover4, S.type2, S.recipe5a, S.recipe5b, S.choose6]
const SIDE_STEPS = [S.side7a, S.side7b]
const RECIPE_DIALOG = '[role="dialog"][aria-label^="How to make"]'
const GRID = '[role="dialog"] .mc-inset'
const SLOT = '[role="dialog"] button[data-interactive="true"]'
const SEARCH = 'input[aria-label="Search items"]'

const data = {
  started: new Date().toISOString(),
  origins: { before: BEFORE, after: AFTER },
  query: QUERY,
  runs: RUNS,
  plans: {},
  steps: {}, // step -> build -> [{ run, ok, m?, ...extras, error? }]
  race: {}, // build -> { expected, trials: [...] }
  pageErrors: {}, // session tag -> messages
  failures: [],
}

const log = (...a) => console.log(...a)
const save = () => {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify(data, null, 2))
}
const errText = (e) => String(e?.message ?? e).split('\n')[0]

function rec(step, build, run, entry) {
  data.steps[step] ??= {}
  data.steps[step][build] ??= []
  data.steps[step][build].push({ run, ...entry })
}

function fail(step, build, run, e) {
  const error = errText(e)
  rec(step, build, run, { ok: false, error })
  data.failures.push({ step, build, run, error })
  log(`  FAIL ${step} [${build}, run ${run}]: ${error}`)
}

async function tryStep(step, build, run, fn) {
  try {
    const out = await fn()
    rec(step, build, run, { ok: true, ...out })
    log(`  ok   ${step} [${build}, run ${run}]`)
  } catch (e) {
    fail(step, build, run, e)
  }
}

/** Runs a whole page session. If the session itself dies, every listed step that did not record a result is marked failed. */
async function session(steps, build, run, tag, url, fn, opts) {
  try {
    await withPage(tag, url, fn, opts)
  } catch (e) {
    for (const s of steps) if (!data.steps[s]?.[build]?.some((x) => x.run === run)) fail(s, build, run, e)
  }
}

function notePageErrors(tag, errors) {
  if (!errors?.length) return
  data.pageErrors[tag] ??= []
  const list = data.pageErrors[tag]
  for (const e of errors) if (list.length < 20 && !list.includes(e)) list.push(e)
}

/** Opens a fresh browser on `url`, runs `fn`, and always closes the browser. */
async function withPage(tag, url, fn, { beforeLoad } = {}) {
  const { browser, page, cdp } = await open(null)
  try {
    if (beforeLoad) await page.evaluateOnNewDocument(beforeLoad)
    await page.goto(url, { waitUntil: 'networkidle0', timeout: 120000 })
    return await fn({ page, cdp })
  } finally {
    notePageErrors(tag, page.errors)
    await browser.close().catch(() => {})
  }
}

/** Like lib.measure, but stops tracing if the action throws, so the next measure can start. */
async function timed(page, cdp, label, action, opts) {
  try {
    return await measure(page, cdp, label, action, opts)
  } catch (e) {
    await page.tracing.stop().catch(() => {})
    throw e
  }
}

// Installed before the page loads, after lib's counter (which it wraps). Counts component renders
// that happen inside the sidebar <aside>: the one without an aria-label (the machine inspector has one).
function installAsideCounter() {
  const hook = window.__REACT_DEVTOOLS_GLOBAL_HOOK__
  if (!hook) return
  const s = (window.__aside = { renders: 0 })
  const TAGS = new Set([0, 1, 11, 14, 15])
  const visit = (fiber, previous, inside) => {
    let inAside = inside
    if (fiber.tag === 5 && fiber.stateNode && fiber.stateNode.tagName === 'ASIDE' && !fiber.stateNode.hasAttribute('aria-label')) inAside = true
    if (inside && TAGS.has(fiber.tag) && (fiber.flags & 1) !== 0) s.renders++
    if (!previous || fiber.child !== previous.child) for (let c = fiber.child; c; c = c.sibling) visit(c, c.alternate, inAside)
  }
  const original = hook.onCommitFiberRoot
  hook.onCommitFiberRoot = function (id, root) {
    try {
      visit(root.current, root.current.alternate, false)
    } catch {}
    return original?.call(this, id, root)
  }
}

// ---- page helpers -------------------------------------------------------------------------------

async function waitForApp(page) {
  await page.waitForFunction((texts) => [...document.querySelectorAll('button')].some((b) => texts.includes(b.textContent.trim())), { timeout: 60000 }, PICK_TEXTS)
  await wait(800)
}

async function openPicker(page) {
  const clicked = await page.evaluate((texts) => {
    const b = [...document.querySelectorAll('button')].find((x) => texts.includes(x.textContent.trim()))
    if (!b) return false
    b.click()
    return true
  }, PICK_TEXTS)
  if (!clicked) throw new Error('no "Pick an item" or "Add item" button')
  await page.waitForSelector(SEARCH, { timeout: 15000 })
  await page.waitForSelector(SLOT, { timeout: 15000 })
}

async function closePicker(page) {
  await page.keyboard.press('Escape')
  await page.waitForFunction((sel) => !document.querySelector(sel), { timeout: 10000 }, SEARCH)
}

const countText = (page) => page.evaluate(() => document.querySelector('[role="dialog"] p.text-ink-soft')?.textContent?.trim() ?? '')
const firstLabel = (page) => page.evaluate((sel) => document.querySelector(sel)?.getAttribute('aria-label') ?? null, SLOT)
const nodeCount = (page) => page.evaluate(() => document.querySelectorAll('.react-flow__node-recipe').length)

async function clearSearch(page) {
  await page.focus(SEARCH)
  await page.keyboard.down('Control')
  await page.keyboard.press('KeyA')
  await page.keyboard.up('Control')
  await page.keyboard.press('Backspace')
  await wait(500)
}

const centerOf = async (page, sel) => {
  const c = await page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const b = el.getBoundingClientRect()
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 }
  }, sel)
  if (!c) throw new Error(`no element for ${sel}`)
  return c
}

const scrollOf = (page, sel) =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel)
    return el ? { top: Math.round(el.scrollTop), height: el.scrollHeight, client: el.clientHeight } : null
  }, sel)

async function resetScroll(page, sel) {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (el) el.scrollTop = 0
  }, sel)
  await wait(250)
}

/** Wheel for `ms`, scrolling down for 30 events and back up for 30, so the list keeps moving without running off the end. */
async function wheel(page, x, y, ms, step = 100, every = 30) {
  await page.mouse.move(x, y)
  const end = Date.now() + ms
  let i = 0
  while (Date.now() < end) {
    await page.mouse.wheel({ deltaY: Math.floor(i / every) % 2 === 0 ? step : -step })
    i++
    await wait(16)
  }
  return i
}

const tipState = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('[role="tooltip"]')
    if (!el) return { visible: false, text: '', left: null, top: null }
    const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(el.style.transform)
    return {
      visible: el.style.visibility === 'visible',
      text: el.textContent.trim().slice(0, 80),
      left: m ? Number(m[1]) : null,
      top: m ? Number(m[2]) : null,
    }
  })

const slotPoints = (page) =>
  page.evaluate((grid, slot) => {
    const sc = document.querySelector(grid).getBoundingClientRect()
    return [...document.querySelectorAll(slot)]
      .map((el) => el.getBoundingClientRect())
      .filter((b) => b.top >= sc.top && b.bottom <= sc.bottom && b.left >= sc.left && b.right <= sc.right)
      .map((b) => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 }))
  }, GRID, SLOT)

const slotSel = (name) => `[aria-label="${name}: choose recipe"]`
const recipeOpen = (page) => page.waitForFunction((d) => document.querySelector(`${d} ul li`), { timeout: 30000 }, RECIPE_DIALOG)
const recipeClosed = (page) => page.waitForFunction((d) => !document.querySelector(d), { timeout: 30000 }, RECIPE_DIALOG)

const recipeInfo = (page) =>
  page.evaluate((d) => {
    const dialog = document.querySelector(d)
    const ul = dialog?.querySelector('ul')
    if (!ul) return null
    const recycling = [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('Recycling'))
    return {
      rows: ul.querySelectorAll(':scope > li').length,
      header: dialog.querySelector('p.text-ink-soft')?.textContent?.trim() ?? '',
      recycling: recycling?.textContent.trim() ?? null,
      listHeight: ul.scrollHeight,
      listClient: ul.clientHeight,
    }
  }, RECIPE_DIALOG)

/** Clicks the nth recipe row's button inside the recipe picker (JS click, as pick-recipe.mjs does). */
const chooseRecipe = (page, nth) =>
  page.evaluate(
    (d, nth) => {
      const b = document.querySelector(`${d} ul > li:nth-child(${nth}) > button`)
      if (!b) return null
      const text = b.textContent.trim()
      b.click()
      return text
    },
    RECIPE_DIALOG,
    nth,
  ).then((label) => {
    if (label === null) throw new Error(`no recipe row ${nth}`)
    return label
  })

async function addByName(page, item) {
  await openPicker(page)
  await page.type(SEARCH, item.search)
  await wait(400)
  await page.keyboard.press('Enter')
  await page.waitForSelector(slotSel(item.name), { timeout: 30000 })
  await wait(300)
}

// The sidebar's scroll box: the overflow-y-auto div inside the <aside> without an aria-label.
async function findSidebarScroller(page) {
  const ok = await page.evaluate(() => {
    const aside = document.querySelector('aside:not([aria-label])')
    window.__scroller = aside ? ([...aside.querySelectorAll('div')].find((d) => d.className.includes('overflow-y-auto')) ?? null) : null
    return !!window.__scroller
  })
  if (!ok) throw new Error('sidebar scroll box not found')
}
const sidebarCenter = (page) =>
  page.evaluate(() => {
    const b = window.__scroller.getBoundingClientRect()
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 }
  })
const sidebarScroll = (page) =>
  page.evaluate(() => ({ top: Math.round(window.__scroller.scrollTop), height: window.__scroller.scrollHeight, client: window.__scroller.clientHeight }))

/** Drags the second visible machine node 96 px right and 48 px down. Reports whether its transform changed. */
async function dragMachine(page) {
  const start = await page.evaluate(() => {
    const canvas = document.querySelector('.react-flow').getBoundingClientRect()
    const visible = [...document.querySelectorAll('.react-flow__node-recipe')].filter((el) => {
      const b = el.getBoundingClientRect()
      return b.left > canvas.left + 10 && b.right < canvas.right - 20 && b.top > canvas.top + 10 && b.bottom < canvas.bottom - 60
    })
    const el = visible[visible.length > 1 ? 1 : 0]
    if (!el) return null
    const b = el.getBoundingClientRect()
    // The centre of the node, not a fixed offset from its top: on the new build's zoomed-out giant plan
    // nodes are only 7-14 px tall, so a point 14 px down misses them and the drag grabs the pane.
    return { id: el.getAttribute('data-id'), x: b.left + b.width / 2, y: b.top + b.height / 2, transform: el.style.transform }
  })
  if (!start) throw new Error('no machine node visible to drag')
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(start.x + i * 8, start.y + i * 4)
    await wait(16)
  }
  await page.mouse.up()
  const after = await page.evaluate((id) => {
    const el = [...document.querySelectorAll('.react-flow__node-recipe')].find((n) => n.getAttribute('data-id') === id)
    return el ? el.style.transform : null
  }, start.id)
  return { id: start.id, before: start.transform, after, moved: after !== start.transform }
}

// ---- suites -------------------------------------------------------------------------------------

/** Empty site: 1a open, 3 scroll, 4 hover, 2 type. Same picker, in that order (3 and 4 need the full list). */
async function runEmpty(build, origin, run) {
  const steps = [S.open1a, S.scroll3, S.hover4, S.type2]
  await session(steps, build, run, `${build} empty site`, origin + '/', async ({ page, cdp }) => {
    await waitForApp(page)
    // warm-up: first open of the picker
    await openPicker(page)
    await closePicker(page)

    await tryStep(S.open1a, build, run, async () => {
      const m = await timed(page, cdp, S.open1a, () => openPicker(page))
      return { m, count: await countText(page) }
    })

    // 3: wheel over the grid for 2 s, cursor resting over it (the full item list, no search)
    const gridC = await centerOf(page, GRID)
    await wheel(page, gridC.x, gridC.y, 300)
    await resetScroll(page, GRID)
    await tryStep(S.scroll3, build, run, async () => {
      const before = await scrollOf(page, GRID)
      let events = 0
      const m = await timed(page, cdp, S.scroll3, async () => {
        events = await wheel(page, gridC.x, gridC.y, 2000)
      })
      return { m, events, scrollBefore: before, scrollAfter: await scrollOf(page, GRID) }
    })
    await resetScroll(page, GRID)

    // 4: move from slot to slot across the visible grid, 20 slots, reading the tooltip after each move
    await tryStep(S.hover4, build, run, async () => {
      const pts = await slotPoints(page)
      if (pts.length < 20) throw new Error(`only ${pts.length} slots visible`)
      const every = Math.max(1, Math.floor(pts.length / 20))
      const chosen = pts.filter((_, i) => i % every === 0).slice(0, 20)
      // warm-up: three unmeasured moves
      for (const p of chosen.slice(0, 3)) {
        await page.mouse.move(p.x, p.y)
        await wait(60)
      }
      const texts = new Set()
      const follow = []
      let visibleMoves = 0
      const m = await timed(page, cdp, S.hover4, async () => {
        for (const p of chosen) {
          await page.mouse.move(p.x, p.y)
          await wait(60)
          const t = await tipState(page)
          if (t.visible) visibleMoves++
          if (t.text) texts.add(t.text)
          follow.push({ dx: t.left === null ? null : Math.round(t.left - p.x), dy: t.top === null ? null : Math.round(t.top - p.y) })
        }
      })
      return { m, slots: chosen.length, visibleMoves, distinctTooltips: texts.size, follow }
    })
    await resetScroll(page, GRID)

    // 2: type the query one key at a time. Warm-up: type it all once, then clear.
    await page.type(SEARCH, QUERY)
    await wait(800)
    await clearSearch(page)
    await resetScroll(page, GRID)
    const chars = [...QUERY]
    const keyOut = []
    let typedOk = true
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i]
      const step = S.key2(i + 1)
      await tryStep(step, build, run, async () => {
        const m = await timed(page, cdp, step, () => page.keyboard.type(ch), { settleMs: 300 })
        const count = await countText(page)
        keyOut[i] = m
        return { m, count, key: ch === ' ' ? 'space' : ch }
      })
      if (!keyOut[i]) typedOk = false
    }
    if (typedOk) {
      await wait(1000)
      await tryStep(S.type2, build, run, async () => {
        const agg = {
          scriptMs: keyOut.reduce((a, m) => a + m.scriptMs, 0),
          renderMs: keyOut.reduce((a, m) => a + m.renderMs, 0),
          longestTaskMs: Math.max(...keyOut.map((m) => m.longestTaskMs)),
          cpuMs: { Layout: keyOut.reduce((a, m) => a + (m.cpuMs.Layout ?? 0), 0) },
          commits: keyOut.reduce((a, m) => a + m.commits, 0),
          renderTotal: keyOut.reduce((a, m) => a + m.renderTotal, 0),
          wallMs: keyOut.reduce((a, m) => a + m.wallMs, 0),
        }
        return { m: agg, count: await countText(page), firstForFullWord: await firstLabel(page) }
      })
    } else {
      fail(S.type2, build, run, new Error('a key failed, total not computed'))
    }
    await closePicker(page)
  })
}

/** Large plan: open the item picker. */
async function runLarge(build, run, link) {
  const steps = [S.open1b]
  if (!link) return fail(S.open1b, build, run, new Error('no plan link'))
  await session(steps, build, run, `${build} large plan`, link, async ({ page, cdp }) => {
    await ready(page)
    const nodes = await nodeCount(page)
    await openPicker(page) // warm-up
    await closePicker(page)
    await tryStep(S.open1b, build, run, async () => {
      const m = await timed(page, cdp, S.open1b, () => openPicker(page))
      return { m, count: await countText(page), nodes }
    })
    await closePicker(page)
  })
}

/** Recipe picker for Stone Dust: 5a open, 5b scroll the list, 6 choose. */
async function runRecipe(build, origin, run) {
  const steps = [S.recipe5a, S.recipe5b, S.choose6]
  await session(steps, build, run, `${build} recipe`, origin + '/', async ({ page, cdp }) => {
    await waitForApp(page)
    await addByName(page, RECIPE_ITEM)
    const slot = slotSel(RECIPE_ITEM.name)
    const list = `${RECIPE_DIALOG} ul`

    // warm-up: open and close
    await page.click(slot)
    await recipeOpen(page)
    await page.keyboard.press('Escape')
    await recipeClosed(page)

    await tryStep(S.recipe5a, build, run, async () => {
      const m = await timed(page, cdp, S.recipe5a, async () => {
        await page.click(slot)
        await recipeOpen(page)
      })
      return { m, info: await recipeInfo(page) }
    })

    await tryStep(S.recipe5b, build, run, async () => {
      const c = await centerOf(page, list)
      const before = await scrollOf(page, list)
      let events = 0
      const m = await timed(page, cdp, S.recipe5b, async () => {
        events = await wheel(page, c.x, c.y, 2000)
      })
      return { m, events, scrollBefore: before, scrollAfter: await scrollOf(page, list) }
    })

    // warm-up choose (recipe 1), then reopen and measure a choice (recipe 2)
    await chooseRecipe(page, 1)
    await recipeClosed(page)
    await page.click(slot)
    await recipeOpen(page)
    await tryStep(S.choose6, build, run, async () => {
      const nodesBefore = await nodeCount(page)
      let label = null
      const m = await timed(
        page,
        cdp,
        S.choose6,
        async () => {
          label = await chooseRecipe(page, 2)
          await recipeClosed(page)
        },
        { settleMs: 600 },
      )
      return { m, label, nodesBefore, nodesAfter: await nodeCount(page) }
    })
  })
}

/** Giant plan, one sidebar column: 7a wheel-scroll the sidebar, 7b drag a machine node with the re-render counter on. */
async function runGiant(col, run, link) {
  const steps = SIDE_STEPS
  if (!link) {
    for (const s of steps) fail(s, col, run, new Error('no plan link'))
    return
  }
  await session(
    steps,
    col,
    run,
    `${col} giant`,
    link,
    async ({ page, cdp }) => {
      await ready(page)
      const nodes = await nodeCount(page)
      await findSidebarScroller(page)
      const c = await sidebarCenter(page)
      // warm-up: scroll once
      await wheel(page, c.x, c.y, 1000)
      await page.evaluate(() => (window.__scroller.scrollTop = 0))
      await wait(300)
      await tryStep(S.side7a, col, run, async () => {
        const before = await sidebarScroll(page)
        let events = 0
        const m = await timed(page, cdp, S.side7a, async () => {
          events = await wheel(page, c.x, c.y, 2000)
        })
        return { m, events, nodes, scrollBefore: before, scrollAfter: await sidebarScroll(page) }
      })
      await page.evaluate(() => (window.__scroller.scrollTop = 0))
      await wait(300)

      // 7b: warm-up drag, then the measured drag
      await dragMachine(page)
      await tryStep(S.side7b, col, run, async () => {
        await page.evaluate(() => {
          if (window.__aside) window.__aside.renders = 0
        })
        let drag = null
        const m = await timed(page, cdp, S.side7b, async () => {
          drag = await dragMachine(page)
        })
        const sidebarRenders = await page.evaluate(() => window.__aside?.renders ?? null)
        return { m, drag, sidebarRenders, counterInstalled: sidebarRenders !== null }
      })
    },
    { beforeLoad: installAsideCounter },
  )
}

async function raceChecks() {
  for (const build of ['before', 'after']) {
    const origin = build === 'before' ? BEFORE : AFTER
    data.race[build] = { expected: null, trials: [] }
    // What Enter should pick: the first result once the full word has settled (1.5 s).
    try {
      await withPage(`${build} race expected`, origin + '/', async ({ page }) => {
        await waitForApp(page)
        await openPicker(page)
        await page.keyboard.type(QUERY, { delay: 0 })
        await wait(1500)
        data.race[build].expected = { first: await firstLabel(page), count: await countText(page) }
        await closePicker(page)
      })
    } catch (e) {
      data.race[build].expectedError = errText(e)
    }
    const expected = data.race[build].expected?.first ?? null
    log(`race ${build}: expected first result for "${QUERY}": ${expected ?? 'unknown'}`)
    for (const delay of RACE_DELAYS) {
      for (let trial = 1; trial <= RACE_TRIALS; trial++) {
        const entry = { delay, trial, expected }
        try {
          await withPage(`${build} race`, origin + '/', async ({ page }) => {
            await waitForApp(page)
            await openPicker(page)
            await page.keyboard.type(QUERY, { delay: 0 })
            if (delay > 0) await wait(delay)
            await page.keyboard.press('Enter')
            await wait(1000)
            entry.added = await page.evaluate(() => [...document.querySelectorAll('aside [aria-label$=": choose recipe"]')].map((el) => el.getAttribute('aria-label').replace(/: choose recipe$/, '')))
            entry.pickerStillOpen = await page.evaluate((sel) => !!document.querySelector(sel), SEARCH)
          })
          entry.ok = entry.added?.length === 1 && entry.added[0] === expected
        } catch (e) {
          entry.error = errText(e)
          entry.ok = false
        }
        data.race[build].trials.push(entry)
        log(`  race ${build}, Enter after ${delay} ms, trial ${trial}: added ${JSON.stringify(entry.added ?? entry.error)} ${entry.ok ? 'OK' : 'WRONG'}`)
      }
    }
  }
}

// ---- report -------------------------------------------------------------------------------------

const cell = (xs) => {
  if (!xs.length) return 'n/a'
  const s = [...xs].sort((a, b) => a - b)
  return `${median(xs)} (${s[0]}–${s[s.length - 1]})`
}
const okEntries = (step, build) => (data.steps[step]?.[build] ?? []).filter((e) => e.ok)
const totalRuns = (step, build) => (data.steps[step]?.[build] ?? []).length
const pick = {
  script: (m) => m.scriptMs,
  render: (m) => m.renderMs,
  layout: (m) => m.cpuMs?.Layout ?? 0,
  longest: (m) => m.longestTaskMs,
  commits: (m) => m.commits,
  renders: (m) => m.renderTotal,
}
const vals = (step, build, f) => okEntries(step, build).map((e) => f(e.m))
const uniq = (xs) => [...new Set(xs)]

function note(step, build) {
  const es = okEntries(step, build)
  if (!es.length) return ''
  const first = es[0]
  switch (step) {
    case S.open1a:
    case S.open1b:
      return `"${first.count}"${step === S.open1b ? `, ${first.nodes} machine nodes` : ''}`
    case S.scroll3:
      return es.map((e) => `${e.scrollBefore.top}→${e.scrollAfter.top}px of ${e.scrollAfter.height}, ${e.events} wheel events`).join('; ')
    case S.hover4:
      return es.map((e) => `tooltip on ${e.visibleMoves}/${e.slots} moves, ${e.distinctTooltips} texts, dx ${uniq(e.follow.map((f) => f.dx)).join('/')}, dy ${uniq(e.follow.map((f) => f.dy)).join('/')}`).join('; ')
    case S.type2:
      return es.map((e) => `"${e.count}", first: ${e.firstForFullWord}`).join('; ')
    case S.recipe5a:
      return `rows ${first.info?.rows}, header "${first.info?.header}", ${first.info?.recycling}, list ${first.info?.listHeight}/${first.info?.listClient}px`
    case S.recipe5b:
      return es.map((e) => `${e.scrollBefore.top}→${e.scrollAfter.top}px of ${e.scrollAfter.height}`).join('; ')
    case S.choose6:
      return es.map((e) => `chose "${e.label}", nodes ${e.nodesBefore}→${e.nodesAfter}`).join('; ')
    case S.side7a:
      return es.map((e) => `${e.nodes} nodes, scrollTop ${e.scrollBefore.top}→${e.scrollAfter.top} of ${e.scrollAfter.height}px`).join('; ')
    case S.side7b:
      return es.map((e) => `node moved ${e.drag?.moved}, sidebar renders ${e.sidebarRenders}`).join('; ')
    default:
      return ''
  }
}

function printReport() {
  const out = []
  out.push(`Before: ${BEFORE}  |  After: ${AFTER}  |  query "${QUERY}"  |  ${RUNS} runs per row  |  medians, (min–max)`)
  out.push('')
  out.push('| step | build | ok runs | script ms | style+layout+paint ms | Layout CPU ms | longest task ms | React commits | component renders | notes |')
  out.push('|---|---|---|---|---|---|---|---|---|---|')
  for (const step of MAIN_STEPS) {
    for (const build of ['before', 'after']) {
      if (!data.steps[step]?.[build]) continue
      out.push(
        `| ${step} | ${build} | ${okEntries(step, build).length}/${totalRuns(step, build)} | ${cell(vals(step, build, pick.script))} | ${cell(vals(step, build, pick.render))} | ${cell(vals(step, build, pick.layout))} | ${cell(vals(step, build, pick.longest))} | ${cell(vals(step, build, pick.commits))} | ${cell(vals(step, build, pick.renders))} | ${note(step, build)} |`,
      )
    }
  }
  out.push('')
  out.push('Giant plan, sidebar (before-old = old plan on BEFORE; before-new = current plan on BEFORE; after = current plan on AFTER):')
  out.push('')
  out.push('| step | column | ok runs | script ms | style+layout+paint ms | Layout CPU ms | longest task ms | React commits | component renders | notes |')
  out.push('|---|---|---|---|---|---|---|---|---|---|')
  for (const step of SIDE_STEPS) {
    for (const col of ['before-old', 'before-new', 'after']) {
      if (!data.steps[step]?.[col]) continue
      out.push(
        `| ${step} | ${col} | ${okEntries(step, col).length}/${totalRuns(step, col)} | ${cell(vals(step, col, pick.script))} | ${cell(vals(step, col, pick.render))} | ${cell(vals(step, col, pick.layout))} | ${cell(vals(step, col, pick.longest))} | ${cell(vals(step, col, pick.commits))} | ${cell(vals(step, col, pick.renders))} | ${note(step, col)} |`,
      )
    }
  }
  out.push('')
  out.push('Typing, per key (script ms | style+layout+paint ms | component renders), median:')
  out.push('')
  out.push('| key | before | after |')
  out.push('|---|---|---|')
  for (let i = 1; i <= [...QUERY].length; i++) {
    const step = S.key2(i)
    const cellFor = (build) => {
      const es = okEntries(step, build)
      if (!es.length) return 'n/a'
      return `${median(es.map((e) => e.m.scriptMs))} | ${median(es.map((e) => e.m.renderMs))} | ${median(es.map((e) => e.m.renderTotal))} | results "${es[0].count}"`
    }
    out.push(`| ${i} "${[...QUERY][i - 1] === ' ' ? 'space' : [...QUERY][i - 1]}" | ${cellFor('before')} | ${cellFor('after')} |`)
  }
  out.push('')
  out.push('Enter check (5 trials per delay, fresh page each trial; "ok" = exactly one item added and it is the first result for the settled full word):')
  out.push('')
  out.push('| build | Enter after | ok | added (per trial) | expected first result |')
  out.push('|---|---|---|---|---|')
  for (const build of ['before', 'after']) {
    const r = data.race[build]
    if (!r) continue
    for (const delay of RACE_DELAYS) {
      const ts = r.trials.filter((t) => t.delay === delay)
      const oks = ts.filter((t) => t.ok).length
      const added = ts.map((t) => (t.error ? `error: ${t.error}` : JSON.stringify(t.added))).join(' · ')
      out.push(`| ${build} | ${delay} ms | ${oks}/${ts.length} | ${added} | ${r.expected?.first ?? r.expectedError ?? 'unknown'} |`)
    }
  }
  out.push('')
  out.push(`Failures (${data.failures.length}):`)
  for (const f of data.failures) out.push(`- ${f.step} [${f.build}, run ${f.run}]: ${f.error}`)
  const pe = Object.entries(data.pageErrors).filter(([, v]) => v.length)
  out.push('')
  out.push(`Page errors: ${pe.length ? '' : 'none'}`)
  for (const [tag, msgs] of pe) out.push(`- ${tag}: ${msgs.slice(0, 3).join(' | ')}`)
  console.log(out.join('\n'))
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const L = {}
  const planTry = (name, fn) => {
    try {
      L[name] = fn()
      data.plans[name] = L[name]
    } catch (e) {
      data.plans[name] = { error: errText(e) }
      log(`plan ${name}: ${errText(e)}`)
    }
  }
  planTry('large_before', () => planLink('large', BEFORE))
  planTry('large_after', () => planLink('large', AFTER))
  planTry('giant_before_old', () => oldPlanLink('giant', BEFORE))
  planTry('giant_before_new', () => planLink('giant', BEFORE))
  planTry('giant_after', () => planLink('giant', AFTER))

  const colLink = { 'before-old': L.giant_before_old, 'before-new': L.giant_before_new, after: L.giant_after }
  const colOrder = [
    ['before-old', 'before-new', 'after'],
    ['before-new', 'after', 'before-old'],
    ['after', 'before-old', 'before-new'],
  ]
  for (let run = 1; run <= RUNS; run++) {
    const order = run % 2 === 1 ? ['before', 'after'] : ['after', 'before']
    for (const build of order) {
      const origin = build === 'before' ? BEFORE : AFTER
      log(`run ${run}, ${build} (${origin}): empty site, large plan, recipe picker`)
      await runEmpty(build, origin, run)
      await runLarge(build, run, build === 'before' ? L.large_before : L.large_after)
      await runRecipe(build, origin, run)
      save()
    }
    for (const col of colOrder[run - 1]) {
      log(`run ${run}, giant plan, column ${col}`)
      await runGiant(col, run, colLink[col])
      save()
    }
  }
  log('Enter check')
  await raceChecks()
  save()
}

try {
  await main()
} catch (e) {
  log('fatal:', errText(e))
  data.failures.push({ step: 'main', build: '-', run: 0, error: errText(e) })
} finally {
  save()
  printReport()
  log(`\nRaw numbers: ${OUT}`)
}
