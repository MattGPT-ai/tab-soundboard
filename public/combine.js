// Chopping and combining: a sound made of pieces, which can be split, moved, repeated and removed.
// A piece is { source, start, end }, and its source is { label, audio, from, to }: the part of some
// decoded audio that it can use. Positions are whole samples, so nothing drifts. Lists of pieces are
// never changed in place, which makes undo simple.
const FADE = 0.005; // seconds, so joins don't click
const sizeOf = (piece) => piece.end - piece.start;
const follows = (a, b) => a && b && a.source === b.source && a.end === b.start; // was never cut
const channelOf = (audio, c) => audio.getChannelData(Math.min(c, audio.numberOfChannels - 1)); // mono goes to both sides
const channelsIn = (sources) => Math.max(...sources.map((s) => Math.min(2, s.audio.numberOfChannels)));

// Where each piece falls in the finished sound
function spansOf(pieces) {
  let at = 0;
  return pieces.map((p) => ({ start: at, end: (at += sizeOf(p)) }));
}
// The finished sound, as one array of samples per channel
function joinPieces(pieces, rate) {
  const spans = spansOf(pieces), channels = channelsIn(pieces.map((p) => p.source));
  return Array.from({ length: channels }, (_, c) => {
    const out = new Float32Array(spans.at(-1).end);
    pieces.forEach((p, i) => {
      const size = sizeOf(p), fade = Math.min(Math.round(FADE * rate), size >> 1), { start, end } = spans[i];
      out.set(channelOf(p.source.audio, c).subarray(p.start, p.end), start);
      if (i > 0 && !follows(pieces[i - 1], p)) for (let k = 0; k < fade; k++) out[start + k] *= k / fade;
      if (i < pieces.length - 1 && !follows(p, pieces[i + 1])) for (let k = 0; k < fade; k++) out[end - 1 - k] *= k / fade;
    });
    return out;
  });
}
// Split the piece at a position. Returns the same list if that is already a join.
function splitAt(pieces, at) {
  const spans = spansOf(pieces), i = spans.findIndex((s) => at > s.start && at < s.end);
  if (i < 0) return pieces;
  const middle = pieces[i].start + at - spans[i].start;
  return pieces.toSpliced(i, 1, { ...pieces[i], end: middle }, { ...pieces[i], start: middle });
}
// Cut a range out, across any number of pieces
function cutOut(pieces, from, to) {
  const parts = splitAt(splitAt(pieces, from), to), spans = spansOf(parts);
  return parts.filter((_, i) => spans[i].end <= from || spans[i].start >= to);
}
// The audio to keep with the sound: every source still in use, end to end, with some extra around the used part
function packSources(pieces, extra) {
  const used = [...new Set(pieces.map((p) => p.source))];
  let at = 0;
  const kept = used.map((source) => {
    const own = pieces.filter((p) => p.source === source);
    const from = Math.max(source.from, Math.min(...own.map((p) => p.start)) - extra);
    const to = Math.min(source.to, Math.max(...own.map((p) => p.end)) + extra);
    const shift = at - from;
    at += to - from;
    return { source, from, to, shift };
  });
  return {
    channels: Array.from({ length: channelsIn(used) }, (_, c) => {
      const out = new Float32Array(at);
      for (const { source, from, to, shift } of kept) out.set(channelOf(source.audio, c).subarray(from, to), from + shift);
      return out;
    }),
    sources: kept.map(({ source, from, to, shift }) => ({ label: source.label, start: from + shift, end: to + shift })),
    pieces: pieces.map((p) => {
      const i = used.indexOf(p.source);
      return { source: i, start: p.start + kept[i].shift, end: p.end + kept[i].shift };
    }),
  };
}

// ---- The view ----
let draft = null; // { id, file, label, isNew, pieces, current, undo }, kept until saved or cancelled
let busy = false; // saving, or loading a sound to add
const isUnsaved = () => Boolean(draft?.undo.length);
const rateOf = () => audioCtx().sampleRate;
function toBuffer(channels) {
  const buffer = audioCtx().createBuffer(channels.length, channels[0].length, rateOf());
  channels.forEach((data, c) => buffer.copyToChannel(data, c));
  return buffer;
}

// Nothing can be changed meanwhile, so no change is left out of a save.
async function whileLocked(action) {
  const parts = document.querySelectorAll('[data-for=combine]');
  busy = true;
  parts.forEach((part) => { part.inert = true; });
  try { return await action(); } finally {
    busy = false;
    parts.forEach((part) => { part.inert = false; });
  }
}

// The sound as it is now: another tab may have changed it
async function latest(sound) {
  await refresh();
  const found = library.sounds.find((s) => s.id === sound.id);
  if (!found) throw new Error('it was deleted');
  return found;
}
// A sound as pieces: one for a plain sound, or all of a combined one's
async function piecesOf(sound) {
  if (!isEditable(sound)) sound = await makeEditable(sound);
  const audio = await loadAudio('editable', sound.id);
  const at = (t) => Math.min(audio.length, Math.round(t * audio.sampleRate));
  if (!sound.pieces) return [{ source: { label: sound.label, audio, from: 0, to: audio.length }, start: at(sound.clipStart), end: at(sound.clipEnd) }];
  const sources = sound.sources.map((s) => ({ label: s.label, audio, from: at(s.start), to: at(s.end) }));
  return sound.pieces.map((p) => ({ source: sources[p.source], start: at(p.start), end: at(p.end) }));
}
async function openCombine(sound, turn) {
  if (draft?.id !== sound.id || !(isUnsaved() || busy)) { // without changes, start from how the sound is now
    sound = await latest(sound);
    const pieces = await piecesOf(sound);
    if (turn !== routeCount) return false; // you moved on while it loaded
    draft = { id: sound.id, file: sound.file, label: sound.label, isNew: !sound.pieces, pieces, current: -1, undo: [] };
    $('find-addable').value = '';
    $('combine-label').value = draft.isNew ? '' : sound.label;
  }
  const buffer = toBuffer(joinPieces(draft.pieces, rateOf()));
  openSnip({ combining: true, joins: joinsOf(draft.pieces) }, buffer, { start: 0, end: buffer.duration });
  $('snip-title').textContent = `${draft.isNew ? 'New sound from' : 'Edit'} "${draft.label}"`;
  $('combine-profile').parentElement.hidden = !draft.isNew;
  $('combine-label').placeholder = 'Name the new sound';
  fillAddable();
  renderPieces();
  return true;
}
const joinsOf = (pieces) => spansOf(pieces).slice(1).map((s) => s.start / rateOf());

// Show another list of pieces. `current` is the piece to select, or -1 for all of it.
function showPieces(pieces, current, head) {
  const buffer = toBuffer(joinPieces(pieces, rateOf())), span = spansOf(pieces)[current];
  Object.assign(draft, { pieces, current });
  ed.joins = joinsOf(pieces);
  replaceBuffer(buffer, span ? span.start / rateOf() : 0, span ? span.end / rateOf() : buffer.duration, head);
  renderPieces();
}
function changePieces(pieces, current = -1, head = headTime()) {
  draft.undo.push({ pieces: draft.pieces, current: draft.current });
  say('');
  showPieces(pieces, current, head);
}
function undoPieces() {
  const last = draft.undo.pop();
  if (last) showPieces(last.pieces, last.current, headTime());
}
function splitHere() {
  const at = Math.round(headTime() * rateOf()), pieces = splitAt(draft.pieces, at);
  if (pieces === draft.pieces) return say('Move the green playhead to where you want to split, then try again.');
  changePieces(pieces, spansOf(pieces).findIndex((s) => s.start === at));
}
function removeSelection() {
  const from = Math.round(ed.start * rateOf()), pieces = cutOut(draft.pieces, from, Math.round(ed.end * rateOf()));
  if (!pieces.length) return say('That is the whole sound. Select just the part to remove.');
  changePieces(pieces, -1, from / rateOf());
}
async function addSound(sound) {
  const adding = draft;
  say('Loading sound…');
  try {
    const added = await whileLocked(async () => piecesOf(await latest(sound)));
    if (draft !== adding) return;
    const pieces = [...draft.pieces, ...added], current = draft.pieces.length;
    if (ed?.combining) return changePieces(pieces, current);
    draft.undo.push({ pieces: draft.pieces, current: draft.current }); // you moved on: it's there when you come back
    draft.pieces = pieces;
    render();
  } catch (err) { say(`Couldn't add that sound: ${err.message}`); }
}
function fillAddable() {
  const wanted = $('add-sound').value, sounds = library.sounds.filter((s) => s.id !== draft?.id || draft.isNew);
  const query = $('find-addable').value, found = sounds.filter((s) => matches(s.label, query));
  $('add-sound').replaceChildren(...(found.length ? found.map((s) => new Option(s.label, s.id)) : [new Option(noMatch(query), '')]));
  $('add-sound').disabled = $('add-to-end').disabled = !found.length;
  if (found.some((s) => s.id === wanted)) $('add-sound').value = wanted;
  $('add-form').hidden = !sounds.length;
}
function movePiece(i, to) {
  const pieces = draft.pieces.toSpliced(i, 1);
  changePieces(pieces.toSpliced(to, 0, draft.pieces[i]), to);
}
function playPiece(i) {
  const wasPlaying = source && draft.current === i;
  showPieces(draft.pieces, i, spansOf(draft.pieces)[i].start / rateOf());
  if (!wasPlaying) playSelection();
}
function renderPieces() {
  const { pieces, current, undo } = draft;
  $('undo-pieces').disabled = !undo.length;
  $('piece-list').replaceChildren(...pieces.map((p, i) => {
    const name = `piece ${i + 1}, ${p.source.label}`;
    const row = el('li', { className: 'piece' },
      button('Play', () => playPiece(i), { ariaLabel: `Play ${name}` }),
      el('span', { className: 'name' }, `${i + 1}. ${p.source.label}`, el('small', { textContent: `${(sizeOf(p) / rateOf()).toFixed(2)} s` })),
      el('span', { className: 'row' },
        button('↑', () => movePiece(i, i - 1), { disabled: i === 0, ariaLabel: `Move ${name} earlier` }),
        button('↓', () => movePiece(i, i + 1), { disabled: i === pieces.length - 1, ariaLabel: `Move ${name} later` }),
        button('Repeat', () => changePieces(pieces.toSpliced(i + 1, 0, { ...p }), i + 1), { ariaLabel: `Repeat ${name}` }),
        button('Remove', () => changePieces(pieces.toSpliced(i, 1)), { disabled: pieces.length === 1, ariaLabel: `Remove ${name}` })));
    row.dataset.index = i;
    row.toggleAttribute('aria-current', i === current);
    row.draggable = pieces.length > 1;
    return row;
  }));
}

async function saveCombined() {
  const label = $('combine-label').value.trim(), saving = draft, rate = rateOf();
  if (!label) { say('Name the sound first.'); return $('combine-label').focus(); }
  const packed = packSources(saving.pieces, Math.round(EXTRA * rate));
  const inSeconds = (list) => list.map((x) => ({ ...x, start: x.start / rate, end: x.end / rate }));
  const editable = toWav(toBuffer(packed.channels), 0, Infinity), finished = toWav(ed.buffer, 0, Infinity);
  const recipe = { sources: inSeconds(packed.sources), pieces: inSeconds(packed.pieces), editableBytes: editable.size };
  const body = new Blob([JSON.stringify(recipe) + '\n', editable, finished]);
  const query = new URLSearchParams({ label, ...(saving.isNew ? { profileId: $('combine-profile').value } : { file: saving.file }) });
  const saved = await whileLocked(() => change('save the sound', () => (saving.isNew ? api('POST', 'combined?' + query, body) : api('PUT', `combined/${saving.id}?${query}`, body))));
  if (!saved || draft !== saving) return;
  draft = null;
  if (ed?.combining) leaveEditor(cameFrom, `Saved "${saved.label}".`);
  else render();
}
function cancelCombine() {
  if (isUnsaved() && !confirm('Discard your changes?')) return;
  draft = null;
  leaveEditor(cameFrom);
}
function initCombine() {
  $('split').onclick = splitHere;
  $('remove-selection').onclick = removeSelection;
  $('undo-pieces').onclick = undoPieces;
  $('find-addable').oninput = fillAddable;
  $('add-form').onsubmit = (e) => {
    e.preventDefault();
    const sound = library.sounds.find((s) => s.id === $('add-sound').value);
    if (sound) addSound(sound);
  };
  makeSortable($('piece-list'), '.piece[draggable=true]', (rows, row) => {
    const from = Number(row.dataset.index), to = rows.indexOf(row);
    if (from !== to) movePiece(from, to);
  }, renderPieces);
  $('combine-form').onsubmit = (e) => { e.preventDefault(); saveCombined(); };
  $('combine-cancel').onclick = cancelCombine;
  addEventListener('keydown', (e) => {
    if (!ed?.combining || busy || e.target.closest('input, select') || e.altKey || e.shiftKey) return;
    const undo = (e.metaKey || e.ctrlKey) && e.key === 'z', split = !e.metaKey && !e.ctrlKey && !e.repeat && e.key.toLowerCase() === 'x';
    if (!undo && !split) return;
    e.preventDefault();
    if (undo) undoPieces(); else splitHere();
  });
}

if (typeof module !== 'undefined') module.exports = { spansOf, joinPieces, splitAt, cutOut, packSources };
