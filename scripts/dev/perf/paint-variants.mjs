// Variants measured by paint-bench.mjs.
//   origin  the static server to load: BEFORE is a copy of the build from before the paint work
//           (node scripts/dev/serve-static.mjs .cache/out-css-before 3004), AFTER the current build.
//   css     injected after load, to screen a candidate without rebuilding.
//
// "Upper bound" variants remove a decoration outright. They do not keep the look; they only say how
// much a cheaper way of drawing the same thing could win at most, so that look-alike candidates are
// written only where there is something to win.
export const BEFORE = process.env.BEFORE_ORIGIN ?? 'http://127.0.0.1:3004'
// The current build (out/), served for these tests: node scripts/dev/serve-static.mjs out 3005
export const AFTER = process.env.AFTER_ORIGIN ?? 'http://127.0.0.1:3005'

const PANEL = '#2a2932'
const PANEL_HI = '#4c4a59'
const PANEL_LO = '#15141a'
const SLOT = '#3d3b49'
const SLOT_LO = '#17161c'
const SLOT_HI = '#5a586e'

// Look-alike window frames. All keep the 4px transparent border, so layout does not move.
const FRAME_PNG =
  "url('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAMAAABEpIrGAAAAD1BMVEVMaXEqKTJMSlkAAAAVFBoZr/1UAAAAAXRSTlMAQObYZgAAAAlwSFlzAAAWJQAAFiUBSVIk8AAAADJJREFUOMtjYAACZhyAAQZorADEYMICGIEArIiOChjRAAsQjCoYmQpgAuiAXgoGQd4EAMCfCQGtLe9IAAAAAElFTkSuQmCC') 8 fill / 4px stretch"

// Two conic gradients draw the inner ring (lit top-left, shaded bottom-right, plain corners) and the
// body; two bands draw the black outline, which leaves the four corner pixels transparent.
const FRAME_CONIC = `
  border-image: none;
  background:
    conic-gradient(at calc(100% - 2px) 2px, ${PANEL} 0 90deg, ${PANEL_LO} 0 180deg, transparent 0 270deg, ${PANEL_HI} 0) 2px 2px / calc(100% - 4px) calc(100% - 4px) no-repeat border-box,
    conic-gradient(at 2px calc(100% - 2px), ${PANEL} 0 90deg, ${PANEL_LO} 0 180deg, ${PANEL} 0 270deg, ${PANEL_HI} 0) 2px 2px / calc(100% - 4px) calc(100% - 4px) no-repeat border-box,
    linear-gradient(#000 0 0) 2px 0 / calc(100% - 4px) 100% no-repeat border-box,
    linear-gradient(#000 0 0) 0 2px / 100% calc(100% - 4px) no-repeat border-box;`

// The same with one solid rectangle per piece (7 layers).
const FRAME_RECTS = `
  border-image: none;
  background:
    linear-gradient(${PANEL_HI} 0 0) 2px 2px / calc(100% - 6px) 2px no-repeat border-box,
    linear-gradient(${PANEL_HI} 0 0) 2px 4px / 2px calc(100% - 8px) no-repeat border-box,
    linear-gradient(${PANEL_LO} 0 0) right 2px top 4px / 2px calc(100% - 6px) no-repeat border-box,
    linear-gradient(${PANEL_LO} 0 0) right 2px bottom 2px / calc(100% - 6px) 2px no-repeat border-box,
    linear-gradient(${PANEL} 0 0) 2px 2px / calc(100% - 4px) calc(100% - 4px) no-repeat border-box,
    linear-gradient(#000 0 0) 2px 0 / calc(100% - 4px) 100% no-repeat border-box,
    linear-gradient(#000 0 0) 0 2px / 100% calc(100% - 4px) no-repeat border-box;`

// As FRAME_CONIC, but the body is a plain background colour (gradients are dithered: their solid
// areas come out up to 1 level off), and the outline bands are hollow so the colour shows through.
const FRAME_CONIC2 = `
  border-image: none;
  background:
    conic-gradient(at calc(100% - 2px) 2px, ${PANEL} 0 90deg, ${PANEL_LO} 0 180deg, transparent 0 270deg, ${PANEL_HI} 0) 2px 2px / calc(100% - 4px) calc(100% - 4px) no-repeat border-box,
    conic-gradient(at 2px calc(100% - 2px), transparent 0 90deg, ${PANEL_LO} 0 180deg, ${PANEL} 0 270deg, ${PANEL_HI} 0) 2px 2px / calc(100% - 4px) calc(100% - 4px) no-repeat border-box,
    linear-gradient(#000 2px, transparent 0 calc(100% - 2px), #000 0) 2px 0 / calc(100% - 4px) 100% no-repeat border-box,
    linear-gradient(to right, #000 2px, transparent 0 calc(100% - 2px), #000 0) 0 2px / 100% calc(100% - 4px) no-repeat border-box,
    ${PANEL} padding-box;`

// One small solid rectangle per piece of outline and ring, body as a plain colour (11 layers).
const FRAME_RECTS2 = `
  border-image: none;
  background:
    linear-gradient(#000 0 0) 2px 0 / calc(100% - 4px) 2px no-repeat border-box,
    linear-gradient(#000 0 0) 2px 100% / calc(100% - 4px) 2px no-repeat border-box,
    linear-gradient(#000 0 0) 0 2px / 2px calc(100% - 4px) no-repeat border-box,
    linear-gradient(#000 0 0) 100% 2px / 2px calc(100% - 4px) no-repeat border-box,
    linear-gradient(${PANEL_HI} 0 0) 2px 2px / calc(100% - 6px) 2px no-repeat border-box,
    linear-gradient(${PANEL_HI} 0 0) 2px 4px / 2px calc(100% - 8px) no-repeat border-box,
    linear-gradient(${PANEL_LO} 0 0) right 2px top 4px / 2px calc(100% - 6px) no-repeat border-box,
    linear-gradient(${PANEL_LO} 0 0) right 2px bottom 2px / calc(100% - 6px) 2px no-repeat border-box,
    linear-gradient(${PANEL} 0 0) right 2px top 2px / 2px 2px no-repeat border-box,
    linear-gradient(${PANEL} 0 0) left 2px bottom 2px / 2px 2px no-repeat border-box,
    ${PANEL} padding-box;`

// Empty-slot tile of .mc-slot-grid as two conic gradients over the slot colour.
const GRID_CONIC = `
  background:
    conic-gradient(at 34px 2px, transparent 0 90deg, ${SLOT_HI} 0 180deg, transparent 0 270deg, ${SLOT_LO} 0),
    conic-gradient(at 2px 34px, transparent 0 90deg, ${SLOT_HI} 0 180deg, transparent 0 270deg, ${SLOT_LO} 0) ${SLOT};
  background-size: 36px 36px;`

// The same tile as bitmaps, 36px for ordinary screens and 72px for high-density ones: the GPU
// samples a bitmap at any scale, where an SVG or gradient tile is drawn again for each new scale.
const GRID_PNG = `
  background-image: image-set(url('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACQAAAAkCAMAAADW3miqAAAACVBMVEVaWG4XFhw9O0nN6CUKAAAACXBIWXMAAAsTAAALEwEAmpwYAAAAJklEQVQ4y2NgJAiYmBiIVMREADAwjCoaVTSqaFTRQCgCE4QAMYoAAy0IlbwhonwAAAAASUVORK5CYII=') 1x, url('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAMAAABiM0N1AAAACVBMVEVaWG4XFhw9O0nN6CUKAAAACXBIWXMAABYlAAAWJQFJUiTwAAAAOklEQVRYw+3MsREAIAzEsJD9hwYaFgjVn1y5Uq0P9anCoR5WNxAIBAKBQCAQCAQCgUAgUCT0ZloutAHYPiJRHEJLNAAAAABJRU5ErkJggg==') 2x);
  background-size: 36px 36px;`

// .mc-slot bevel (inset shadows) as two conic gradients.
const SLOT_CONIC = `
  box-shadow: none;
  background:
    conic-gradient(at calc(100% - 2px) 2px, ${SLOT_LO} 0 90deg, ${SLOT_HI} 0 180deg, transparent 0 270deg, ${SLOT_LO} 0),
    conic-gradient(at 2px calc(100% - 2px), ${SLOT} 0 90deg, ${SLOT_HI} 0 180deg, ${SLOT_LO} 0);`

export const VARIANTS = {
  before: { origin: BEFORE },
  after: { origin: AFTER },
  // The current build without the progress arrow's animation: what the arrow alone still costs.
  afternp: { origin: AFTER, css: '.progress-arrow-fill { animation: none !important }' },

  // Belts of the selected machine: one 2px step (one GUI pixel) ten times a second.
  march10: { origin: BEFORE, css: '.flow-edge-dash[data-moving="true"] { animation: flow-march 1s steps(10) infinite }' },
  march5: { origin: BEFORE, css: '.flow-edge-dash[data-moving="true"] { animation: flow-march 1s steps(5) infinite }' },
  nomarch: { origin: BEFORE, css: '.flow-edge-dash[data-moving="true"] { animation: none }' },
  noprogress: { origin: BEFORE, css: '.progress-arrow-fill { animation: none !important }' },
  // What the progress arrow still costs once the belts are stepped (its animation is set inline).
  march10np: { origin: BEFORE, css: '.flow-edge-dash[data-moving="true"] { animation: flow-march 1s steps(10) infinite } .progress-arrow-fill { animation: none !important }' },

  // Upper bounds.
  plainwin: { origin: BEFORE, css: `.mc-panel { border-image: none; background: ${PANEL}; border-color: #000 }` },
  noslotgrid: { origin: BEFORE, css: '.mc-slot-grid { background-image: none }' },
  nobevel: { origin: BEFORE, css: '.mc-slot { box-shadow: none }' },
  nostar: { origin: BEFORE, css: '.starfield { background-image: none }' },

  // Look-alike candidates.
  framepng: { origin: BEFORE, css: `.mc-panel { border-image: ${FRAME_PNG} }` },
  frameconic: { origin: BEFORE, css: `.mc-panel { ${FRAME_CONIC} }` },
  framerects: { origin: BEFORE, css: `.mc-panel { ${FRAME_RECTS} }` },
  frameconic2: { origin: BEFORE, css: `.mc-panel { ${FRAME_CONIC2} }` },
  framerects2: { origin: BEFORE, css: `.mc-panel { ${FRAME_RECTS2} }` },
  gridconic: { origin: BEFORE, css: `.mc-slot-grid { ${GRID_CONIC} }` },
  gridpng: { origin: BEFORE, css: `.mc-slot-grid { ${GRID_PNG} }` },
  gridpngpx: { origin: BEFORE, css: `.mc-slot-grid { ${GRID_PNG} image-rendering: pixelated; }` },
  slotconic: { origin: BEFORE, css: `.mc-slot { ${SLOT_CONIC} }` },

  // Fewer paint property nodes and paint chunks (what Layerize works through on every frame).
  // Ports are invisible: hidden instead of transparent, so each is not an opacity effect of its own.
  handlevis: { origin: BEFORE, css: '.react-flow__handle { opacity: 1; visibility: hidden }' },
  // The progress arrow's <svg> clips to its box by default; nothing of it lies outside.
  svgvis: { origin: BEFORE, css: '.react-flow__node svg { overflow: visible }' },
  handlesvg: { origin: BEFORE, css: '.react-flow__handle { opacity: 1; visibility: hidden } .react-flow__node svg { overflow: visible }' },
  // Rejected before; measured again here only to have numbers next to the others.
  wcv: { origin: BEFORE, css: '.react-flow__viewport { will-change: transform }' },
}
