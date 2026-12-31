/**
 * The one Plotly build the app uses, for drawing and for exporting. It is more
 * than 1 MB compressed, so it is loaded when the first chart appears.
 */
export async function loadPlotly() {
  const { default: Plotly } = await import('plotly.js-dist-min');
  return Plotly;
}

let hasWebGL: boolean | undefined;

/** Whether charts can be drawn on the GPU. Browsers refuse it on some machines, such as virtual ones. */
export function canUseWebGL(): boolean {
  hasWebGL ??= document.createElement('canvas').getContext('webgl') !== null;
  return hasWebGL;
}
