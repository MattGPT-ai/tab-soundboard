// The waveform editor: pick ranges out of a recording, or re-trim a single sound.
const PEAK_SIZE = 256; // samples per precomputed peak
const MIN_CLIP = 0.02, MIN_VIEW = 0.2; // seconds

let ed = null; // { recording, sound or combining, buffer, peaks, start, end, head, from, to }
let source = null; // the playing AudioBufferSourceNode, with .offset and .startedAt
let ctx;
// A fixed rate: the default follows the speakers, and a headset in a call would lower the quality of saved sounds.
const audioCtx = () => (ctx ??= new AudioContext({ sampleRate: 48000 }));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function computePeaks(buffer) {
  const peaks = new Float32Array(Math.ceil(buffer.length / PEAK_SIZE));
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      const v = Math.abs(data[i]), p = (i / PEAK_SIZE) | 0;
      if (v > peaks[p]) peaks[p] = v;
    }
  }
  return peaks;
}

function withPeaks(buffer) {
  const peaks = computePeaks(buffer);
  let max = 0;
  for (const v of peaks) if (v > max) max = v;
  return { buffer, peaks, max: max || 1 };
}

// `item` is { recording }, { sound } or { combining, joins }; `select` is an optional { start, end } to open at.
function openSnip(item, buffer, select) {
  closeSnip();
  const total = buffer.duration;
  ed = { ...item, ...withPeaks(buffer), start: 0, end: total, head: 0, from: 0, to: total };
  return resetSnip(select);
}
// Back to how the editor looks when it opens.
function resetSnip(select) {
  stopSnip();
  $('speed').value = 1;
  const { buffer, peaks } = ed, total = buffer.duration;
  const toTime = (p) => (p * PEAK_SIZE) / buffer.sampleRate;
  const first = peaks.findIndex((v) => v > 0.01), last = peaks.findLastIndex((v) => v > 0.01);
  if (select) setRange(select.start, select.end);
  else if (first >= 0) setRange(toTime(first), toTime(last + 1)); // skip silence at the ends
  else setRange(0, total);
  ed.head = ed.start;
  if (select && ed.recording) zoomToSelection();
  else setView(0, total);
  return first >= 0; // false when the recording is silent
}
// Show changed audio in the same view, keeping the zoom.
function replaceBuffer(buffer, start, end, head) {
  stopSnip();
  const showedAll = ed.to - ed.from >= ed.buffer.duration;
  Object.assign(ed, withPeaks(buffer), { head: clamp(head, 0, buffer.duration) });
  setRange(start, end);
  setView(ed.from, showedAll ? ed.from + buffer.duration : ed.to);
}
function closeSnip() {
  stopSnip();
  ed = null;
}

function setRange(start, end) {
  // Pieces can be shorter than a snip, and selecting one mustn't take in its neighbour.
  const total = ed.buffer.duration, min = Math.min(ed.combining ? 1 / ed.buffer.sampleRate : MIN_CLIP, total);
  ed.start = clamp(start || 0, 0, total - min);
  ed.end = clamp(end || 0, ed.start + min, total);
  $('start').value = ed.start.toFixed(2);
  $('end').value = ed.end.toFixed(2);
  $('length').textContent = `${(ed.end - ed.start).toFixed(2)} s selected`;
  draw();
}

// ---- Playback ----
function headTime() {
  if (!source) return ed.head;
  // outputLatency: line the playhead up with what is being heard, not what is queued
  const played = audioCtx().currentTime - source.startedAt - (audioCtx().outputLatency || 0);
  return clamp(source.offset + Math.max(0, played) * source.playbackRate.value, 0, source.until);
}
function stopSnip() {
  if (!source) return;
  ed.head = headTime();
  source.onended = null;
  source.stop();
  source = null;
  $('play').textContent = 'Play';
  $('play-selection').textContent = 'Play selection';
}
async function playSnip(from, until, button, activeText) {
  stopSounds();
  stopSnip();
  const ac = audioCtx(), editor = ed;
  await ac.resume();
  if (ed !== editor || source) return;
  const node = ac.createBufferSource();
  node.buffer = ed.buffer;
  node.playbackRate.value = +$('speed').value; // slower is also lower, like tape, which keeps sharp starts sharp
  node.connect(ac.destination);
  Object.assign(node, { offset: from, until, startedAt: ac.currentTime, button, activeText });
  node.onended = () => { stopSnip(); ed.head = until; draw(); };
  node.start(0, from, until - from);
  source = node;
  $(button).textContent = activeText;
  requestAnimationFrame(follow);
}
function follow() {
  if (!source) return;
  const t = headTime(), span = ed.to - ed.from;
  if (!drag && t > ed.to) setView(t, t + span); // turn the page
  draw();
  requestAnimationFrame(follow);
}
function togglePlay() {
  if (source) { stopSnip(); return draw(); }
  const total = ed.buffer.duration;
  playSnip(ed.head >= total - 0.01 ? 0 : ed.head, total, 'play', 'Pause');
}
function playSelection() {
  const wasSelection = source && $('play-selection').textContent === 'Stop';
  stopSnip();
  if (wasSelection) { ed.head = ed.start; return draw(); }
  playSnip(ed.start, ed.end, 'play-selection', 'Stop');
}
const WRONG_ORDER = 'The end has to come after the start. Move the start first.';
const clearOrderNote = () => { if ($('status').textContent === WRONG_ORDER) say(''); };
// A start past the end begins a new selection, for the next sound. An end before the start is refused.
function moveStart(t) {
  setRange(t, ed.end > t + MIN_CLIP ? ed.end : ed.buffer.duration);
  clearOrderNote();
}
function moveEnd(t) {
  if (t <= ed.start) {
    setRange(ed.start, ed.end); // puts a typed number back
    return say(WRONG_ORDER);
  }
  setRange(ed.start, t);
  clearOrderNote();
}
const markStart = () => moveStart(headTime());
const markEnd = () => moveEnd(headTime());

// Takes effect right away: carries on from the same place if something is playing.
function changeSpeed() {
  if (!source) return;
  const { until, button, activeText } = source;
  stopSnip();
  if (ed.head < until) playSnip(ed.head, until, button, activeText);
  else draw();
}
function nextSpeed() {
  const speed = $('speed');
  speed.selectedIndex = (speed.selectedIndex + 1) % speed.options.length;
  changeSpeed();
}

// ---- Zoom and pan ----
function setView(from, to) {
  const total = ed.buffer.duration, span = clamp(to - from, Math.min(MIN_VIEW, total), total);
  ed.from = clamp(from, 0, total - span);
  ed.to = ed.from + span;
  draw();
}
function zoom(factor, around = (ed.from + ed.to) / 2) {
  const total = ed.buffer.duration;
  const span = clamp((ed.to - ed.from) * factor, Math.min(MIN_VIEW, total), total);
  const share = (around - ed.from) / (ed.to - ed.from);
  setView(around - share * span, around + (1 - share) * span);
}
function zoomToSelection() {
  const pad = (ed.end - ed.start) * 0.25;
  setView(ed.start - pad, ed.end + pad);
}

// ---- Drawing ----
function paint(canvas, from, to) {
  const scale = devicePixelRatio || 1;
  const w = canvas.width = Math.round(canvas.clientWidth * scale), h = canvas.height = Math.round(canvas.clientHeight * scale);
  const g = canvas.getContext('2d'), rate = ed.buffer.sampleRate;
  const x = (t) => ((t - from) / (to - from)) * w;
  const styles = getComputedStyle(document.documentElement);

  g.fillStyle = getComputedStyle(canvas).outlineColor; // ranges already saved as sounds
  g.globalAlpha = 0.18;
  for (const s of ed.recording ? soundsFrom(ed.recording) : []) g.fillRect(x(s.start), 0, Math.max(1, x(s.end) - x(s.start)), h);

  const perPixel = ((to - from) * rate) / w, coarse = perPixel >= PEAK_SIZE;
  const channels = coarse ? [ed.peaks] : Array.from({ length: ed.buffer.numberOfChannels }, (_, c) => ed.buffer.getChannelData(c));
  const step = coarse ? perPixel / PEAK_SIZE : perPixel, offset = (from * rate) / (coarse ? PEAK_SIZE : 1);
  g.fillStyle = getComputedStyle(canvas).color;
  for (let px = 0; px < w; px++) {
    const a = Math.floor(offset + px * step), b = Math.max(a + 1, Math.floor(offset + (px + 1) * step));
    let peak = 0;
    for (const data of channels) for (let i = a; i < b && i < data.length; i++) { const v = Math.abs(data[i]); if (v > peak) peak = v; }
    const t = from + (px / w) * (to - from), bar = Math.max(1, (peak / ed.max) * h * 0.9);
    g.globalAlpha = t >= ed.start && t <= ed.end ? 0.95 : 0.3;
    g.fillRect(px, (h - bar) / 2, 1, bar);
  }
  g.globalAlpha = 1;
  for (const t of ed.joins ?? []) g.fillRect(x(t) - scale / 2, 0, Math.max(1, scale), h);
  return { g, w, h, x, scale, edge: styles.getPropertyValue('--edge') };
}
function draw() {
  if (!ed || $('view-snip').hidden) return;
  const head = headTime();
  let { g, w, h, x, scale, edge } = paint($('wave'), ed.from, ed.to);
  g.fillStyle = edge;
  g.fillRect(x(ed.start), 0, 2 * scale, h);
  g.fillRect(x(ed.end) - 2 * scale, 0, 2 * scale, h);
  g.fillStyle = '#2fb344';
  g.fillRect(x(head) - scale / 2, 0, Math.max(1, scale), h);

  ({ g, w, h, x, scale, edge } = paint($('overview'), 0, ed.buffer.duration));
  g.strokeStyle = edge;
  g.lineWidth = 2 * scale;
  g.strokeRect(x(ed.from) + scale, scale, Math.max(3 * scale, x(ed.to) - x(ed.from) - 2 * scale), h - 2 * scale);
  $('snip-time').textContent = `${clock(head, 2)} / ${clock(ed.buffer.duration, 2)}`;
}

// ---- Mouse and touch ----
let drag = null;
function timeAt(event) {
  const box = $('wave').getBoundingClientRect();
  return clamp(ed.from + ((event.clientX - box.left) / box.width) * (ed.to - ed.from), 0, ed.buffer.duration);
}
function initSnip() {
  const wave = $('wave'), overview = $('overview');
  wave.onpointerdown = (e) => {
    if (e.button) return;
    const t = timeAt(e), grab = (8 / wave.clientWidth) * (ed.to - ed.from);
    const toStart = Math.abs(t - ed.start), toEnd = Math.abs(t - ed.end);
    // Near an edge, move that edge; anywhere else starts a new selection.
    const edge = Math.min(toStart, toEnd) > grab ? null : toStart < toEnd ? 'start' : 'end';
    drag = { x: e.clientX, anchor: t, edge, moved: false };
    wave.setPointerCapture(e.pointerId);
  };
  wave.onpointermove = (e) => {
    if (!drag || (!drag.moved && Math.abs(e.clientX - drag.x) < 4)) return;
    drag.moved = true;
    const t = timeAt(e);
    // An edge stops at the other one, so they can't swap places.
    if (drag.edge === 'start') setRange(Math.min(t, ed.end - MIN_CLIP), ed.end);
    else if (drag.edge === 'end') setRange(ed.start, t);
    else setRange(Math.min(t, drag.anchor), Math.max(t, drag.anchor));
  };
  wave.onpointerup = (e) => {
    const wasClick = drag && !drag.moved && !drag.edge;
    drag = null;
    if (!wasClick) return;
    const playing = Boolean(source);
    stopSnip();
    ed.head = timeAt(e);
    draw();
    if (playing) togglePlay();
  };
  wave.onpointercancel = () => { drag = null; };
  wave.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const shift = (e.deltaX / wave.clientWidth) * (ed.to - ed.from);
      setView(ed.from + shift, ed.to + shift);
    } else zoom(Math.exp(clamp(e.deltaY, -60, 60) * 0.01), timeAt(e));
  }, { passive: false });

  const pan = (e) => {
    const box = overview.getBoundingClientRect(), span = ed.to - ed.from;
    const t = ((e.clientX - box.left) / box.width) * ed.buffer.duration;
    setView(t - span / 2, t + span / 2);
  };
  overview.onpointerdown = (e) => { overview.setPointerCapture(e.pointerId); pan(e); };
  overview.onpointermove = (e) => { if (e.buttons) pan(e); };

  $('play').onclick = togglePlay;
  $('play-selection').onclick = playSelection;
  $('speed').onchange = () => { $('speed').blur(); changeSpeed(); }; // blur so the shortcuts keep working
  $('set-start').onclick = markStart;
  $('set-end').onclick = markEnd;
  $('zoom-in').onclick = () => zoom(0.5);
  $('zoom-out').onclick = () => zoom(2);
  $('zoom-selection').onclick = zoomToSelection;
  $('zoom-all').onclick = () => setView(0, ed.buffer.duration);
  $('start').onchange = () => moveStart(+$('start').value);
  $('end').onchange = () => moveEnd(+$('end').value);
  // After a mouse click, give the keys back to the shortcuts below.
  $('view-snip').addEventListener('click', (e) => { if (e.detail) e.target.closest('button')?.blur(); });

  addEventListener('resize', draw);
  addEventListener('keydown', (e) => {
    if (!ed || $('view-snip').hidden || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    if (e.target.closest('input, select') || (e.key === ' ' && e.target.closest('button, a'))) return;
    const action = { ' ': togglePlay, p: playSelection, i: markStart, o: markEnd, s: nextSpeed }[e.key.toLowerCase()];
    if (!action) return;
    e.preventDefault();
    action();
  });
}

// 16-bit PCM WAV of a range
function toWav(buffer, start, end) {
  const rate = buffer.sampleRate, channels = Math.min(2, buffer.numberOfChannels);
  const from = Math.floor(start * rate), frames = Math.min(buffer.length, Math.floor(end * rate)) - from;
  const bytes = frames * channels * 2, view = new DataView(new ArrayBuffer(44 + bytes));
  const text = (at, s) => [...s].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + bytes, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels * 2, true);
  view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, bytes, true);
  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < frames; i++) {
      view.setInt16(44 + (i * channels + c) * 2, clamp(data[from + i], -1, 1) * 32767, true);
    }
  }
  return new Blob([view], { type: 'audio/wav' });
}
