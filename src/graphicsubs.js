// libbitsub's renderers for PGS and VobSub, as the Player uses them.
import { PgsRenderer, VobSubRenderer } from 'libbitsub';

// 2.0.0 marks "nothing drawn yet" and "no cue at this time" with the same −1 (`lastRenderedIndex`), and draws only on a
// change. So a line on screen stayed there when the next position had none: jumping while PAUSED (since 2.0 nothing runs
// between the jump and `seeked` then) and moving the offset (all versions). −2 is what the library itself uses where a
// redraw has to happen. Both hooks are its protected ones; `.claude/lbs-test/cases.mjs stale` says when this can go.
const clearsGaps = (Renderer) => class extends Renderer {
  onSeek() { super.onSeek(); this.lastRenderedIndex = -2; }
  get timeOffset() { return super.timeOffset; }
  set timeOffset(seconds) { super.timeOffset = seconds; this.lastRenderedIndex = -2; this.renderPausedFrame(); }
};
export const PgsSubtitles = clearsGaps(PgsRenderer);
export const VobSubSubtitles = clearsGaps(VobSubRenderer);
