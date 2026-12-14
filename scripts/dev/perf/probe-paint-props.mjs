// Counts the elements whose style makes the browser treat them as a paint unit of their own
// (a transform, a clip, an effect, containment). Each one adds work to every frame that repaints
// anything, so a jump in these counts between two builds explains a jump in "Layerize" time.
//   node scripts/dev/perf/probe-paint-props.mjs [origin] [size]
import { PROD, open, planLink, ready } from './lib.mjs'

const origin = process.argv[2] ?? PROD
const size = process.argv[3] ?? 'giant'
const { browser, page } = await open(planLink(size, origin))
await ready(page)

const counts = await page.evaluate(() => {
  const out = {}
  const examples = {}
  const add = (name, el) => {
    out[name] = (out[name] ?? 0) + 1
    examples[name] ??= `${el.tagName.toLowerCase()}.${String(el.className?.baseVal ?? el.className).split(' ').slice(0, 4).join('.')}`
  }
  const all = document.querySelectorAll('*')
  for (const el of all) {
    const s = getComputedStyle(el)
    if (s.transform !== 'none') add('transform', el)
    if (s.willChange !== 'auto') add(`will-change: ${s.willChange}`, el)
    if (s.contain !== 'none') add(`contain: ${s.contain}`, el)
    if (s.contentVisibility !== 'visible') add(`content-visibility: ${s.contentVisibility}`, el)
    if (s.opacity !== '1') add('opacity below 1', el)
    if (s.filter !== 'none') add('filter', el)
    if (s.backdropFilter && s.backdropFilter !== 'none') add('backdrop-filter', el)
    if (s.mixBlendMode !== 'normal') add('mix-blend-mode', el)
    if (s.isolation !== 'auto') add('isolation', el)
    if (s.clipPath !== 'none') add('clip-path', el)
    if (s.maskImage && s.maskImage !== 'none') add('mask', el)
    if (s.overflowX !== 'visible' || s.overflowY !== 'visible') add(`overflow: ${s.overflowX} ${s.overflowY}`, el)
    if (s.position === 'fixed' || s.position === 'sticky') add(`position: ${s.position}`, el)
    if (s.animationName !== 'none') add(`animation: ${s.animationName}`, el)
    if (s.display === 'none') add('display: none', el)
    if (s.visibility !== 'visible') add(`visibility: ${s.visibility}`, el)
  }
  return {
    elements: all.length,
    nodes: document.querySelectorAll('.react-flow__node').length,
    edges: document.querySelectorAll('.react-flow__edge').length,
    svgs: document.querySelectorAll('svg').length,
    paths: document.querySelectorAll('path').length,
    counts: Object.entries(out).sort((a, b) => b[1] - a[1]).map(([name, n]) => `${String(n).padStart(6)}  ${name.padEnd(34)} e.g. ${examples[name]}`),
  }
})
console.log(`${origin}  ${size}: ${counts.elements} elements, ${counts.nodes} nodes, ${counts.edges} edges, ${counts.svgs} svg, ${counts.paths} paths`)
console.log(counts.counts.join('\n'))
await browser.close()
