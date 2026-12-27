<script module>
  let titles = 0;
</script>

<script>
  // The frame of every dialog (§142): the darkening, the focus trap, the fade, Back. Fourteen dialogs built their own,
  // at four darknesses (70/80/85/90 %) and one with a blur over the whole screen — now one. What sits inside, the
  // panel with its width, padding and colour, stays with each dialog. The panel grows in from 96 % while the darkening
  // fades (`.dialog-frame > *` in app.css, §213) — whatever dialog it is, by being its first child.
  //   onBack     — Back closes it (stopPropagation, so App's own Back handling stays out). Left out where App handles
  //                Back itself (SyncPlay, the exit question) or the dialog listens on the window (the card menu).
  //   onkeydown  — the dialog's other keys (▲▼ scrolling a long text); Back is decided first.
  //   onBackdrop — a pointer click on the darkening; a convenience, the remote closes with Back or a button.
  //   z          — its layer: dialogs stack over views and over each other (a picker over Details).
  //   solid      — the app's background instead of the darkening: what lies under it must not show (the parental
  //                PIN's lock over a profile, §152).
  // The trap is on this element, the darkening inside it. A pointer press on the darkening must not move focus there:
  // the frame covers the screen, so no arrow would lead anywhere from it — mousedown is held back and focus stays in
  // the panel (where the trap sat on the panel, the pull-back used to put it on the first button instead).
  // On the way out the trap goes at once (dropTrapOnOutro), so focus can go back to the opener during the fade. The
  // outro starts a moment AFTER the flush that closed the dialog: a focus return that stands down while something else
  // holds focus must let go of a button in here first (App's restoreContextFocus).
  import { isBackKey, uiFade, dropTrapOnOutro, trapOnReopen } from '../utils.js';

  let { onBack, onkeydown, onBackdrop, z = 'z-[100]', solid = false, children } = $props();

  function keydown(e) {
    if (onBack && isBackKey(e)) { e.preventDefault(); e.stopPropagation(); onBack(); return; }
    onkeydown?.(e);
  }
  function click(e) {
    if (onBackdrop && e.target === e.currentTarget) onBackdrop();
  }
  function keepFocus(e) {
    if (e.target === e.currentTarget) e.preventDefault();
  }
  let entry = null;   // what took focus first: where the dialog opens, and where it opens again out of its fade
  // Audio Guidance (§246): the dialog is named by its title, the first heading in it, and a panel that takes focus
  // itself (a text to read, a list still loading) reads as a document under that title — without, the TV announced a
  // bare dialog. Looked up once at mount: the panel and its heading are there by then.
  function named(frame) {
    const h = frame.querySelector('h1, h2, h3');
    if (!h) return;
    h.id ||= `dialog-title-${++titles}`;
    frame.setAttribute('aria-labelledby', h.id);
    const panel = frame.firstElementChild;
    if (panel?.getAttribute('tabindex') === '-1' && !panel.hasAttribute('role')) {
      panel.setAttribute('role', 'document');
      panel.setAttribute('aria-labelledby', h.id);
    }
  }
</script>

<div data-focus-trap role="dialog" aria-modal="true" tabindex="-1"
  transition:uiFade onoutrostart={dropTrapOnOutro} onintrostart={(e) => trapOnReopen(e, entry)}
  class="dialog-frame fixed inset-0 {z} {solid ? 'bg-gray-900' : 'bg-black/90'} flex items-center justify-center p-8"
  onkeydown={keydown} onclick={click} onmousedown={keepFocus} onfocusin={(e) => entry ??= e.target} {@attach named}>
  {@render children()}
</div>
