// The data load runs on the main thread in slices, so the browser can paint the loading screen and
// answer input in between instead of freezing until the whole load is done.
//
// Why not a Web Worker: the app needs the parsed recipes on the main thread, and handing them over
// from a worker (structured clone) costs the main thread more than parsing them there (about 125 ms
// against 70 ms in Chrome, measured with scripts/dev/perf/fixH-probe.mjs).

/** Resolves in a new task, after the tasks already queued (a React render, input events, a due frame). */
export function nextTask(): Promise<void> {
  // A message, not setTimeout(0): timers in a background tab run at most once a second, which would
  // make a load started in a tab that is not shown take many seconds.
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      resolve()
    }
    channel.port2.postMessage(null)
  })
}

/** Resolves once the browser has painted a frame, so a label React was just asked to show is on screen. */
export async function nextPaint(): Promise<void> {
  // React renders the update in a task of its own; this lets it run first.
  await nextTask()
  await new Promise<void>((resolve) => {
    // A hidden tab paints nothing and runs no animation frames until it is shown again.
    if (document.hidden) return resolve()
    const done = () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', done)
      resolve()
    }
    const frame = requestAnimationFrame(done)
    document.addEventListener('visibilitychange', done)
  })
  // Animation frame callbacks run just before the frame is painted; the next task runs after it.
  await nextTask()
}

/** How much of recipes.json one slice parses: 512 K characters take about 5 to 10 ms. */
const SLICE_CHARS = 1 << 19

/**
 * `JSON.parse(text).recipes` for recipes.json, a slice of recipes at a time with `pause()` between
 * slices. Parsed in one call, the 7 MB file blocks the page for about 100 ms on a first visit.
 *
 * scripts/build-data.mjs writes the file as {"v":1,"recipes":[[0,"id",...],[3,"id",...],...]}. A slice
 * ends where one recipe ends and the next begins: "],[" followed by the next recipe's type number and
 * the quote that opens its id. Outside a string that only happens between recipes. Wherever else it
 * might cut (inside a string, or inside a recipe), the slice would not be valid JSON on its own, and
 * any surprise in the layout ends up in the fallback: the whole text parsed in one go, which gives the
 * same result, or throws the same error, as before.
 */
export async function parseRecipes<T>(text: string, pause: () => Promise<void>, sliceChars = SLICE_CHARS): Promise<T[]> {
  const head = '"recipes":['
  const open = text.indexOf(head)
  try {
    if (open < 0 || !text.endsWith(']}')) throw new Error('not the layout this expects')
    // Whatever comes before the array must be the start of the top-level object, such as {"v":1,
    JSON.parse(`${text.slice(0, open + head.length)}]}`)
    const end = text.length - 2
    const cut = /\],\[\d+,"/g
    const recipes: T[] = []
    for (let from = open + head.length; from < end; ) {
      cut.lastIndex = Math.min(from + sliceChars, end)
      const found = cut.exec(text)
      // `to` is the comma after the slice's last recipe, or the end of the array.
      const to = found && found.index < end ? found.index + 1 : end
      const slice = JSON.parse(`[${text.slice(from, to)}]`) as T[]
      for (const recipe of slice) recipes.push(recipe)
      from = to + 1
      if (from < end) await pause()
    }
    return recipes
  } catch {
    return (JSON.parse(text) as { recipes: T[] }).recipes
  }
}
