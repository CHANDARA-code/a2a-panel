const { sleep } = require('./shared');

const SETTLES_MS = 60;
const SCROLLS_WITHIN_MS = 300;
const SHORTEST_TAP_MS = 40;
const LONGEST_TAP_MS = 600;

const clickAt = (x, y) => `(() => {
  const spot = document.elementFromPoint(${x}, ${y});
  const control = spot.closest('button, a, label, input, textarea, select, [role=button]') || spot;
  if (control.matches('input, textarea, select')) control.focus();
  control.click();
})()`;

function iphoneCommands({ act, evaluate, letGo }) {
  let pressedAt = 0;
  const isInReach = (y, high) => y < high - 2;
  const touch = async (x, y, heldMs = SHORTEST_TAP_MS) => {
    await act({
      type: 'pointer',
      id: 'finger',
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', origin: 'viewport', x: Math.round(x), y: Math.round(y), duration: 0 },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: heldMs },
        { type: 'pointerUp', button: 0 },
        { type: 'pause', duration: 30 }
      ]
    });
    await letGo();
  };

  return {
    'Input.dispatchMouseEvent': async ({ type, x, y }) => {
      if (type === 'mousePressed') pressedAt = Date.now();
      if (type !== 'mouseReleased') return;
      const heldMs = Math.max(SHORTEST_TAP_MS, Math.min(LONGEST_TAP_MS, Date.now() - pressedAt));
      const { scrolled, high } = await evaluate('({ scrolled: visualViewport.pageTop, high: innerHeight })');
      if (isInReach(y + scrolled, high)) await touch(x, y + scrolled, heldMs);
      else await evaluate(clickAt(x, y));
      await sleep(SETTLES_MS);
    },
    'Input.insertText': async ({ text }) => {
      const { x, y } = await evaluate(`(() => {
        const field = document.activeElement;
        field.scrollIntoView({ block: 'center' });
        const { left, top, width, height } = field.getBoundingClientRect();
        return { x: left + Math.min(width / 2, 60), y: top + height / 2 + visualViewport.pageTop };
      })()`);
      await sleep(SCROLLS_WITHIN_MS);
      if (isInReach(y, await evaluate('innerHeight'))) await touch(x, y);
      await sleep(SCROLLS_WITHIN_MS);
      await evaluate(`document.execCommand('insertText', false, ${JSON.stringify(text)})`);
    },
    'Emulation.setDeviceMetricsOverride': () => {}
  };
}

module.exports = { iphoneCommands };
