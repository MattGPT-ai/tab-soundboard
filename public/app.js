// Views, playback and recording. The waveform editor is in snip.js, chopping in combine.js, and importing folders in folder.js.
const $ = (id) => document.getElementById(id);
let library = { recordings: [], sounds: [], profiles: [] };
let editing = false;

function say(text, ...nodes) { $('status').replaceChildren(text, ...nodes); }
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const button = (text, onclick, props) => el('button', { textContent: text, onclick, ...props });
function clock(t, digits = 0) {
  const rounded = Number(t.toFixed(digits)), m = Math.floor(rounded / 60);
  return `${m}:${(rounded - m * 60).toFixed(digits).padStart(digits ? digits + 3 : 2, '0')}`;
}
const matches = (text, query) => text.toLowerCase().includes(query.trim().toLowerCase());
const noMatch = (query, where = '', kind = 'sounds') => `No ${kind}${where} match "${query.trim()}".`;
const soundsFrom = (recording) => library.sounds.filter((s) => s.recordingId === recording.id && s.end !== null);

const EXTRA = 5; // seconds kept on each side of a sound, so it can be re-trimmed later
const isEditable = (sound) => typeof sound.clipEnd === 'number';
const lengthOf = (s) => (isEditable(s) ? s.clipEnd - s.clipStart : s.end === null ? null : s.end - s.start);

// ---- Settings, remembered in this browser ----
const settings = { pressMode: localStorage.getItem('press-mode') ?? 'overlap', maxVoices: 5, look: 'blocks' }; // press-mode: an older key
try { Object.assign(settings, JSON.parse(localStorage.getItem('settings'))); } catch { /* keep the defaults */ }
function applySettings() {
  document.documentElement.dataset.look = $('look').value = settings.look;
  $('press-mode').value = settings.pressMode;
  $('max-voices').value = settings.maxVoices;
  $('max-voices-setting').hidden = settings.pressMode === 'single';
}
function setSetting(name, value) {
  settings[name] = value;
  localStorage.setItem('settings', JSON.stringify(settings));
  applySettings();
}
$('look').onchange = () => { setSetting('look', $('look').value); render(); };
$('press-mode').onchange = () => setSetting('pressMode', $('press-mode').value);
$('max-voices').onchange = () => setSetting('maxVoices', Math.round(clamp(+$('max-voices').value || 5, 2, 20)));
applySettings();

async function api(method, path, body) {
  if (window.backend) return backend.call(method, path, body); // the iPhone app
  const res = await fetch('/api/' + path, { method, body: body === undefined || body instanceof Blob ? body : JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}
async function fetchAudio(kind, id, version = '') {
  if (window.backend) return backend.audio(kind, id);
  const res = await fetch(`/audio/${kind}/${id}${version}`);
  if (!res.ok) throw new Error((await res.json()).error);
  return res.arrayBuffer();
}
const loadAudio = async (kind, id, version) => audioCtx().decodeAudioData(await fetchAudio(kind, id, version));
// A range plus the extra audio around it, ready to send
function withExtra(buffer, start, end) {
  const from = Math.max(0, start - EXTRA), to = Math.min(buffer.duration, end + EXTRA);
  return { wav: toWav(buffer, from, to), clipStart: start - from, clipEnd: end - from };
}
// Sounds saved by earlier versions have no extra audio until this adds it.
async function addExtra(sound, recordingBuffer) {
  const { wav, clipStart = '', clipEnd = '' } = recordingBuffer
    ? withExtra(recordingBuffer, sound.start, sound.end)
    : { wav: new Blob([await fetchAudio('sounds', sound.id)]) };
  return api('PUT', `sounds/${sound.id}?` + new URLSearchParams({ clipStart, clipEnd }), wav);
}
async function makeEditable(sound) {
  const recording = sound.end !== null && library.recordings.find((r) => r.id === sound.recordingId);
  // Without its recording, the sound itself is all there is to work with.
  const result = await addExtra(sound, recording && await loadAudio('recordings', recording.id).catch(() => null));
  await refresh();
  return result;
}
async function refresh() {
  library = await api('GET', 'library');
  render();
}
// Run a change, then show the library as it now is on disk.
async function change(what, action) {
  try {
    const result = await action();
    await refresh();
    return result;
  } catch (err) { say(`Couldn't ${what}: ${err.message}`); }
}

// ---- Playing sounds: several at once, including the same one repeatedly ----
const MAX_CACHED = 40;
let voices = []; // oldest first: { id, node }, where node is null until the audio is ready
const cache = new Map(); // decoded sounds, so repeat presses start instantly
let output;

// Everything goes through a limiter, so loud sounds don't distort when they stack up.
function buildOutput(ac) {
  const limiter = new DynamicsCompressorNode(ac, { threshold: -3, knee: 0, ratio: 20, attack: 0.002, release: 0.1 });
  const level = new GainNode(ac, { gain: 0.82 }); // undoes the boost browsers add after compressing
  limiter.connect(level).connect(ac.destination);
  return limiter;
}
const versionOf = (sound) => `?v=${sound.clipStart}-${sound.clipEnd}-${sound.file}`; // changes when the sound is edited
function decoded(sound) {
  const key = sound.id + versionOf(sound);
  const audio = cache.get(key) ?? loadAudio('sounds', sound.id, versionOf(sound));
  cache.delete(key);
  cache.set(key, audio); // most recently used last
  audio.catch(() => cache.delete(key));
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
  return audio;
}
function markPlaying() {
  const ids = new Set(voices.map((v) => v.id));
  document.querySelectorAll('[data-sound]').forEach((b) => b.classList.toggle('playing', ids.has(b.dataset.sound)));
  $('stop-all').disabled = !voices.length;
  showOnDisplay();
  if (!following) followSounds();
}
// The Drum machine look has a small display for what is playing.
function showOnDisplay() {
  if (settings.look !== 'machine') return;
  const labels = new Set(voices.map((v) => library.sounds.find((s) => s.id === v.id)?.label));
  $('display-name').textContent = [...labels].reverse().join(' + ') || 'Ready';
  $('display-count').textContent = voices.length ? `${voices.length} playing` : '';
  const newest = library.sounds.find((s) => s.id === voices.at(-1)?.id), path = $('display-wave').querySelector('path');
  if (!newest) return path.setAttribute('d', 'M0 20H100');
  shapeOf(newest, 90).then((d) => { if (voices.at(-1)?.id === newest.id) path.setAttribute('d', d); }, () => {});
}
// Keep each pad's --done (0 to 1) in step with the newest copy of its sound.
let following = false;
function followSounds() {
  const started = voices.filter((v) => v.node), playing = new Map(started.map((v) => [v.id, v]));
  const show = (node, voice) => node.style.setProperty('--done', voice ? Math.min(1, (ctx.currentTime - voice.startedAt) / voice.node.buffer.duration) : 0);
  document.querySelectorAll('.pad').forEach((pad) => show(pad, playing.get(pad.dataset.sound)));
  show($('display'), started.at(-1));
  following = voices.length > 0;
  if (following) requestAnimationFrame(followSounds);
}
function endVoice(voice) {
  voices = voices.filter((v) => v !== voice);
  voice.node?.stop();
  markPlaying();
}
const stopSounds = (id) => voices.filter((v) => !id || v.id === id).forEach(endVoice);

async function playSound(sound) {
  if (ed) { stopSnip(); draw(); }
  if (settings.pressMode === 'single') stopSounds(); // so the same sound starts over
  const voice = { id: sound.id, node: null };
  voices.push(voice);
  if (voices.length > settings.maxVoices) endVoice(voices[0]);
  markPlaying();
  try {
    const ac = audioCtx(), [buffer] = await Promise.all([decoded(sound), ac.resume()]);
    if (!voices.includes(voice)) return; // stopped before it was ready
    output ??= buildOutput(ac);
    voice.node = new AudioBufferSourceNode(ac, { buffer });
    voice.node.onended = () => endVoice(voice);
    voice.node.connect(output);
    voice.node.start();
    voice.startedAt = ac.currentTime;
  } catch (err) {
    endVoice(voice);
    say("Couldn't play that sound: " + err.message);
  }
}
// A sound's waveform as an SVG path of upright bars, in a 100 x 40 box
const shapes = new Map();
async function shapeOf(sound, bars) {
  const key = `${sound.id}${versionOf(sound)}/${bars}`;
  if (!shapes.has(key)) {
    const data = (await decoded(sound)).getChannelData(0), peaks = new Array(bars).fill(0);
    for (let i = 0; i < data.length; i++) {
      const bar = Math.floor((i / data.length) * bars), v = Math.abs(data[i]);
      if (v > peaks[bar]) peaks[bar] = v;
    }
    const max = Math.max(...peaks) || 1;
    shapes.set(key, peaks.map((v, i) => {
      const h = Math.max(1, (v / max) * 18), x = ((i + 0.5) * 100) / bars;
      return `M${x.toFixed(2)} ${(20 - h).toFixed(1)}V${(20 + h).toFixed(1)}`;
    }).join(''));
  }
  return shapes.get(key);
}
function waveSvg() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 100 40');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
  return svg;
}
const PAD_COLORS = 6;
function padFor(sound) {
  const pad = soundButton(sound, 'pad', '');
  pad.append(el('span', { className: 'pad-name', textContent: sound.label }));
  pad.dataset.color = library.sounds.indexOf(sound) % PAD_COLORS;
  if (settings.look === 'classic') return pad;
  const wave = waveSvg(), length = lengthOf(sound);
  pad.append(el('span', { className: 'pad-info' }, wave, length === null ? '' : `${length.toFixed(1)} s`), el('span', { className: 'pad-done' }));
  shapeOf(sound, 24).then((d) => wave.firstChild.setAttribute('d', d), () => {}); // playing it will report the problem
  return pad;
}
function soundButton(sound, className = '', text = sound.label) {
  const b = button(text, () => playSound(sound), { className });
  b.dataset.sound = sound.id;
  return b;
}

// ---- Profiles ----
const ALL = 'all', NEW = 'new';
const currentProfile = () => library.profiles.find((p) => p.id === $('profile').value);
function fillProfiles(select, ...extra) {
  const wanted = select.value || localStorage.getItem('profile');
  select.replaceChildren(...library.profiles.map((p) => new Option(p.name, p.id)), ...extra);
  select.value = [...select.options].some((o) => o.value === wanted) ? wanted : select.options[0].value;
}
async function createProfile(suggested = '') {
  const name = prompt('Profile name', suggested);
  return name?.trim() ? change('create the profile', () => api('POST', 'profiles', { name })) : null;
}
// Where to add a sound that is being saved: a profile, none, or one made on the spot
function fillAddTo(select) {
  fillProfiles(select, new Option('No profile', ALL), new Option('New profile…', NEW));
  const choose = (id) => { select.value = select.dataset.chosen = id; };
  choose(select.value);
  select.onchange = async () => {
    if (select.value !== NEW) return choose(select.value);
    choose(select.dataset.chosen); // in case it is cancelled
    const profile = await createProfile(select.dataset.suggested);
    if (profile) choose(profile.id);
  };
}
function showProfile(id) {
  localStorage.setItem('profile', id);
  $('profile').value = $('snip-profile').value = $('combine-profile').value = id;
  render();
}
const setSounds = (profile, soundIds) => change('update the profile', () => api('PATCH', 'profiles/' + profile.id, { soundIds }));

function renderBoard() {
  const profile = currentProfile(), byId = new Map(library.sounds.map((s) => [s.id, s]));
  const sounds = profile ? profile.soundIds.map((id) => byId.get(id)) : library.sounds;
  const canEdit = editing && profile, query = $('find-board').value, searching = Boolean(query.trim());
  $('edit-board').textContent = editing ? 'Done' : 'Edit';
  $('edit-board').setAttribute('aria-pressed', editing);
  $('edit-board').disabled = !profile;
  $('profile-tools').hidden = $('adder').hidden = !canEdit;

  const move = (i, by) => {
    const ids = [...profile.soundIds];
    [ids[i], ids[i + by]] = [ids[i + by], ids[i]];
    setSounds(profile, ids);
  };
  $('grid').replaceChildren(...sounds.map((sound, i) => {
    const cell = el('div', { className: 'cell', hidden: !matches(sound.label, query) }, padFor(sound));
    if (canEdit) {
      if (!searching) cell.draggable = true; // the order only makes sense with every sound showing
      cell.dataset.id = sound.id;
      cell.append(el('div', { className: 'tools' },
        button('←', () => move(i, -1), { disabled: searching || i === 0, ariaLabel: `Move ${sound.label} earlier` }),
        button('→', () => move(i, 1), { disabled: searching || i === sounds.length - 1, ariaLabel: `Move ${sound.label} later` }),
        button('Edit', () => editSound(sound), { className: 'wide' }),
        button('✕', () => setSounds(profile, profile.soundIds.filter((id) => id !== sound.id)),
          { title: 'Remove from this profile', ariaLabel: `Remove ${sound.label} from this profile` })));
    }
    return cell;
  }));
  if (!sounds.length) {
    $('grid').append(el('p', { className: 'muted', textContent: library.sounds.length
      ? 'This profile is empty. Click Edit to add sounds.'
      : 'No sounds yet. Click Record a tab to capture some audio, then snip sounds out of it.' }));
  } else if (!sounds.some((s) => matches(s.label, query))) {
    $('grid').append(el('p', { className: 'muted', textContent: noMatch(query, profile ? ' on this profile' : '') }));
  }
  $('grid').classList.toggle('searching', searching);
  renderOtherProfiles(profile, searching && query);
  if (canEdit) renderAvailable();
}
// Profiles that a search matches, by their name or by the sounds on them
function renderOtherProfiles(current, query) {
  const found = !query ? [] : library.profiles.filter((p) => p !== current).map((p) => {
    const count = library.sounds.filter((s) => p.soundIds.includes(s.id) && matches(s.label, query)).length;
    return { ...p, count, wanted: count > 0 || matches(p.name, query) };
  }).filter((p) => p.wanted);
  $('other-profiles').hidden = !found.length;
  $('other-profiles').replaceChildren(el('span', { className: 'muted', textContent: 'Other profiles:' }), ...found.map((p) => (
    button(p.count ? `${p.name} (${p.count} sound${p.count === 1 ? '' : 's'})` : p.name, () => {
      if (!p.count) $('find-board').value = ''; // found by its name, so show all of it
      editing = false;
      showProfile(p.id);
    }))));
}
function renderAvailable() {
  const profile = currentProfile(), query = $('find-available').value;
  const others = library.sounds.filter((s) => !profile.soundIds.includes(s.id)), found = others.filter((s) => matches(s.label, query));
  $('find-available').hidden = !others.length;
  $('available').replaceChildren(...found.map((s) => button('+ ' + s.label, () => setSounds(profile, [...profile.soundIds, s.id]))));
  if (!found.length) $('available').append(el('span', { className: 'muted', textContent: others.length ? noMatch(query) : 'Every sound is already on this profile.' }));
}

// Drag to reorder: the other items make room as one moves. `done` gets the items in their new order,
// and `undo` puts them back when the drag is cancelled.
function makeSortable(area, itemSelector, done, undo) {
  let dragged = null;
  area.ondragstart = (e) => {
    const item = e.target.closest?.(itemSelector);
    if (!item) return;
    dragged = item;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', '');
    setTimeout(() => item.classList.add('dragging')); // after the browser has taken its picture of it
  };
  area.ondragenter = area.ondragover = (e) => { // enter too, for a quick flick and release
    if (!dragged?.isConnected) return; // redrawn meanwhile
    e.preventDefault();
    const over = e.target.closest?.(itemSelector);
    if (!over || over === dragged) return;
    const isLater = dragged.compareDocumentPosition(over) & Node.DOCUMENT_POSITION_FOLLOWING;
    if (isLater) over.after(dragged); else over.before(dragged);
  };
  area.ondrop = (e) => {
    if (!dragged?.isConnected) return;
    e.preventDefault();
    dragged.classList.remove('dragging');
    const item = dragged;
    dragged = null; // so ending the drag doesn't undo it
    done([...area.querySelectorAll(itemSelector)], item);
  };
  area.ondragend = () => {
    if (!dragged) return;
    dragged = null;
    undo();
  };
}
makeSortable($('view-board'), '.cell[draggable]', async (cells) => {
  const profile = currentProfile(), ids = cells.map((c) => c.dataset.id);
  if (profile && ids.join() !== profile.soundIds.join() && !await setSounds(profile, ids)) renderBoard();
}, () => { renderBoard(); markPlaying(); });

// ---- Lists ----
function renameRecording(item) {
  const label = prompt('New name', item.label);
  if (label?.trim()) change('rename it', () => api('PATCH', 'recordings/' + item.id, { label }));
}
// Resolves to 'trash', 'forever' or '' (cancelled)
function askDelete(label, text) {
  const dialog = $('delete-dialog');
  $('delete-title').textContent = `Delete "${label}"?`;
  $('delete-text').textContent = text;
  $('delete-trash').hidden = !library.canTrash;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => { dialog.onclose = () => resolve(dialog.returnValue); });
}
const deletePath = (kind, item, how) => `${kind}/${item.id}${how === 'trash' ? '?trash=1' : ''}`;
const deletedText = (item, how) => (how === 'trash' ? `Moved "${item.label}" to the Trash.` : `Deleted "${item.label}".`);

async function deleteSound(sound) {
  const how = await askDelete(sound.label, 'It will be removed from every profile.' + (isUnsaved() && draft.id === sound.id ? ' Your unsaved pieces from it will be lost too.' : ''));
  if (!how) return;
  stopSounds(sound.id);
  if (!await change('delete it', () => api('DELETE', deletePath('sounds', sound, how)))) return;
  if (draft?.id === sound.id) draft = null;
  say(deletedText(sound, how));
}
async function deleteRecording(recording) {
  const how = await askDelete(recording.label, 'Sounds you made from it are kept, each with up to 5 seconds of extra audio on both sides so you can still edit them.');
  if (!how) return;
  const older = soundsFrom(recording).filter((s) => !isEditable(s));
  if (older.length) {
    say('Keeping a little extra audio for its sounds…');
    try {
      const buffer = ed?.recording?.id === recording.id ? ed.buffer : await loadAudio('recordings', recording.id);
      for (const sound of older) await addExtra(sound, buffer);
    } catch (err) {
      say('');
      if (!confirm(`Couldn't keep extra audio for the sounds from this recording (${err.message}). Delete it anyway? You won't be able to make those sounds longer.`)) return;
    }
  }
  if (!await change('delete it', () => api('DELETE', deletePath('recordings', recording, how)))) return;
  if (ed?.recording?.id === recording.id) leaveEditor('recordings', deletedText(recording, how));
  else say(deletedText(recording, how));
}
function soundRow(sound) {
  const recording = library.recordings.find((r) => r.id === sound.recordingId);
  const on = library.profiles.filter((p) => p.soundIds.includes(sound.id)).map((p) => p.name);
  const length = lengthOf(sound);
  const details = [length !== null && `${length.toFixed(2)} s`, sound.pieces && `${sound.pieces.length} piece${sound.pieces.length === 1 ? '' : 's'}`, recording && `from ${recording.label}`, on.length ? `on ${on.join(', ')}` : 'not on a profile'];
  const row = el('li', {},
    soundButton(sound, '', 'Play'),
    el('span', { className: 'name' }, sound.label, el('small', { textContent: details.filter(Boolean).join(' · ') })));
  if (recording && sound.end !== null) row.append(button('Show in recording', () => showRecording(recording, sound)));
  row.append(button('Edit', () => editSound(sound)));
  if (!sound.pieces) row.append(button(isUnsaved() && draft.id === sound.id ? 'Continue chopping' : 'Chop & combine', () => chopSound(sound)));
  row.append(button('Delete', () => deleteSound(sound)));
  return row;
}
function recordingRow(recording) {
  const count = soundsFrom(recording).length;
  const details = [recording.duration !== null && clock(recording.duration), new Date(recording.createdAt).toLocaleString(), `${count} sound${count === 1 ? '' : 's'}`];
  return el('li', {},
    el('span', { className: 'name' }, recording.label, el('small', { textContent: details.filter(Boolean).join(' · ') })),
    button('Snip sounds', () => showRecording(recording)),
    button('Rename', () => renameRecording(recording)),
    button('Delete', () => deleteRecording(recording)));
}
function fillList(id, rows, empty) {
  $(id).replaceChildren(...(rows.length ? rows : [el('li', { className: 'muted', textContent: empty })]));
}

// A list that can be searched by name
function fillSearchable(id, items, toRow, search, kind) {
  const query = search.value, found = items.filter((item) => matches(item.label, query));
  search.hidden = !items.length;
  fillList(id, found.map(toRow), items.length ? noMatch(query, '', kind) : `No ${kind} yet.`);
}
const renderSounds = () => fillSearchable('sound-list', library.sounds, soundRow, $('find-sound'), 'sounds');
const renderRecordings = () => fillSearchable('recording-list', library.recordings.toReversed(), recordingRow, $('find-recording'), 'recordings');

function render() {
  fillProfiles($('profile'), new Option('All sounds', ALL));
  fillAddTo($('snip-profile'));
  fillAddTo($('combine-profile'));
  fillAddTo($('import-profile'));
  renderBoard();
  renderSounds();
  renderRecordings();
  if (ed?.combining) fillAddable();
  if (ed?.recording) {
    ed.recording = library.recordings.find((r) => r.id === ed.recording.id) ?? ed.recording;
    $('snip-title').textContent = ed.recording.label;
    fillList('snip-list', soundsFrom(ed.recording).map(soundRow), 'None yet. Select a part of the waveform, name it, and save.');
    draw();
  }
  markPlaying();
}

// ---- Views: #board, #sounds, #recordings, #settings, #snip/<recording id>, #edit/<sound id>, #combine/<sound id> ----
let handoff = null; // what to open next: { id, buffer, select, message }
let notice = ''; // what to say after moving to another view
let cameFrom = 'sounds'; // where to go back to after editing a sound
let routeCount = 0;
function showRecording(recording, select, extra) {
  handoff = { id: recording.id, select, ...extra };
  if (location.hash === '#snip/' + recording.id) route();
  else location.hash = 'snip/' + recording.id;
}
function openEditor(view, sound) {
  cameFrom = location.hash.slice(1) || 'board';
  location.hash = `${view}/${sound.id}`;
}
const chopSound = (sound) => openEditor('combine', sound);
const editSound = (sound) => (sound.pieces ? chopSound(sound) : openEditor('edit', sound));
function leaveEditor(view, message = '') {
  notice = message;
  location.hash = view;
}
async function route() {
  const turn = ++routeCount;
  const [view, id] = (location.hash.slice(1) || 'board').split('/');
  const editingSound = view === 'edit' || view === 'combine', name = editingSound ? 'snip' : $('view-' + view) ? view : 'board';
  document.querySelectorAll('main > section').forEach((s) => { s.hidden = s.id !== 'view-' + name; });
  document.querySelectorAll('nav a').forEach((a) => a.toggleAttribute('aria-current', a.hash === '#' + (editingSound ? 'sounds' : name === 'snip' ? 'recordings' : name)));
  stopSounds();
  say(notice);
  notice = '';
  const { buffer: ready, select, message } = handoff && handoff.id === id ? handoff : {};
  handoff = null;
  const open = !editingSound && ed?.recording && ed.recording.id === id ? ed.buffer : null;
  if (name !== 'snip') {
    closeSnip();
    return render(); // a sound may have unsaved pieces by now
  }
  document.querySelectorAll('[data-for]').forEach((part) => { part.hidden = part.dataset.for !== view; });
  if (view === 'combine') return openPieces(id, turn);
  if (editingSound) return openSound(id, turn);

  const recording = library.recordings.find((r) => r.id === id);
  if (!recording) { location.hash = 'recordings'; return; }
  let buffer = ready || open;
  if (!buffer) {
    closeSnip();
    $('view-snip').hidden = true;
    say('Loading recording…');
    try {
      buffer = await loadAudio('recordings', id);
    } catch (err) {
      if (turn === routeCount) say(`Couldn't open that recording: ${err.message}`);
      return;
    }
    if (turn !== routeCount) return; // you moved on while it loaded
    $('view-snip').hidden = false;
  }
  const hasSound = openSnip({ recording }, buffer, select);
  $('snip-label').value = '';
  render();
  say(hasSound ? message || '' : 'This recording is silent. Check that "Also share tab audio" was on and the video was playing.');
  if (recording.duration === null) change('save its length', () => api('PATCH', 'recordings/' + id, { duration: buffer.duration }));
}

async function openPieces(id, turn) {
  closeSnip();
  $('view-snip').hidden = true;
  const sound = library.sounds.find((s) => s.id === id);
  if (!sound) { location.hash = 'sounds'; return; }
  if (isUnsaved() && draft.id !== id && !confirm(`You have unsaved pieces from "${draft.label}". Discard them?`)) return location.replace('#combine/' + draft.id);
  say('Loading sound…');
  try {
    if (!await openCombine(sound, turn)) return;
  } catch (err) {
    if (turn === routeCount) say(`Couldn't open that sound: ${err.message}`);
    return;
  }
  $('view-snip').hidden = false;
  draw();
  say('');
}
async function openSound(id, turn) {
  closeSnip();
  $('view-snip').hidden = true;
  let sound = library.sounds.find((s) => s.id === id);
  if (!sound) { location.hash = 'sounds'; return; }
  if (sound.pieces) return location.replace('#combine/' + id);
  say('Loading sound…');
  let buffer;
  try {
    if (!isEditable(sound)) sound = await makeEditable(sound);
    buffer = await loadAudio('editable', id);
  } catch (err) {
    if (turn === routeCount) say(`Couldn't open that sound: ${err.message}`);
    return;
  }
  if (turn !== routeCount) return; // you moved on while it loaded
  $('view-snip').hidden = false;
  $('snip-title').textContent = `Edit "${sound.label}"`;
  $('edit-label').value = sound.label;
  const hasExtra = buffer.duration - (sound.clipEnd - sound.clipStart) > 0.05;
  $('edit-note').textContent = hasExtra
    ? "This is the sound's own copy, not the recording. It has up to 5 seconds extra on each side, so you can make the sound longer."
    : "This is the sound's own copy. There is no extra audio around it, so you can only make it shorter.";
  openSnip({ sound }, buffer, { start: sound.clipStart, end: sound.clipEnd });
  say('');
}

// ---- Recording and importing: save the whole thing first, snip after ----
let recorder = null, unsaved = null;
let shared = null; // the tab's audio stream, kept open so it can be recorded again without choosing it again

async function saveRecording(blob, label, ext, duration = '') {
  unsaved = blob;
  say('Saving recording…');
  try {
    const recording = await api('POST', 'recordings?' + new URLSearchParams({ label, ext, duration }), blob);
    library = await api('GET', 'library');
    unsaved = null;
    render();
    showRecording(recording, null, { message: 'Recording saved. Snip as many sounds from it as you like.' });
  } catch (err) {
    const link = el('a', { href: URL.createObjectURL(blob), download: `${label}.${ext}`, textContent: 'Download it' });
    say(`Couldn't save the recording: ${err.message}. `, link, ' so it isn\'t lost, then import it later.');
  }
}

function showRecordButtons() {
  $('record').className = recorder ? 'recording' : 'primary';
  if (!recorder) $('record').textContent = shared ? 'Record same tab' : 'Record a tab';
  $('record-other').hidden = !shared || Boolean(recorder);
}
// Ask for a tab and stay connected to it. Resolves to false if none was shared.
async function chooseTab() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'browser' }, // open on the tab list; Chrome needs video, but only audio is recorded
      monitorTypeSurfaces: 'exclude', // a whole screen isn't what we want here
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      selfBrowserSurface: 'exclude',
    });
  } catch (err) {
    say(err.name === 'NotAllowedError' ? 'Recording cancelled.' : "Couldn't record: " + err.message);
    return false;
  }
  stream.getVideoTracks().forEach((t) => t.stop());
  const [track] = stream.getAudioTracks();
  if (!track) {
    say('No audio was shared. Pick a Chrome tab and turn on "Also share tab audio".');
    return false;
  }
  shared?.getTracks().forEach((t) => t.stop());
  shared = new MediaStream([track]);
  const mine = shared;
  track.onended = () => { // the tab was closed, or you clicked Chrome's "Stop sharing"
    if (shared !== mine) return;
    shared = null;
    if (recorder?.state === 'recording') recorder.stop(); // keep what was captured so far
    showRecordButtons();
  };
  return true;
}
async function record(another) {
  if (recorder) return recorder.stop();
  if (unsaved && !confirm('The last recording was not saved. Discard it?')) return;
  const again = shared && !another;
  if (!again && !await chooseTab()) return;
  startRecording(shared);
  say(again
    ? 'Recording the same tab. Switch to it and press play, then come back and click Stop recording.'
    : 'Recording. Let the video play as long as you like, then come back and click Stop recording. You can snip out the parts you want afterwards.');
}
// `done` runs once recording ends, before saving. The label defaults to the date and time.
function startRecording(stream, name, done = () => {}) {
  stopSounds();
  if (ed) stopSnip();
  const chunks = [], startedAt = Date.now();
  const label = name || 'Recording ' + new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const tick = () => { $('record').textContent = `Stop recording ${clock((Date.now() - startedAt) / 1000)}`; };
  const timer = setInterval(tick, 500);
  recorder = new MediaRecorder(stream, { audioBitsPerSecond: 256000 });
  recorder.ondataavailable = (e) => chunks.push(e.data);
  recorder.onstop = () => {
    clearInterval(timer);
    recorder = null;
    showRecordButtons();
    done();
    saveRecording(new Blob(chunks), label, 'webm', (Date.now() - startedAt) / 1000).then(() => report(unsaved ? 'idle' : 'saved'));
  };
  recorder.start(1000);
  showRecordButtons();
  tick();
  report('recording');
}

// Used by the Chrome extension in extension/, which hands over a tab's audio without the chooser.
const report = (state) => window.postMessage({ tabRecorder: state }, location.origin);
window.tabRecorder = {
  state: () => (recorder ? 'recording' : unsaved ? 'unsaved' : 'idle'),
  stop() { recorder?.stop(); },
  // Resolves to a problem to show, or nothing if recording started.
  async start(streamId, title) {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } } });
    } catch (err) { return `Couldn't record this tab: ${err.message}`; }
    const [track] = stream.getAudioTracks();
    if (recorder) { track.stop(); return 'Already recording'; }
    // Capturing this way silences the tab, so play its sound from here.
    const speakers = new AudioContext();
    speakers.createMediaStreamSource(stream).connect(speakers.destination);
    speakers.resume();
    startRecording(stream, title?.replace(/ - YouTube$/, '').trim(), () => { track.stop(); speakers.close(); });
    track.onended = () => { if (recorder?.stream === stream && recorder.state === 'recording') recorder.stop(); };
    say(`Recording "${title}". Click the extension's icon again to stop.`);
  },
};
$('record').onclick = () => record(false);
$('record-other').onclick = () => record(true);

async function importFile(file) {
  const [, name, ext] = file.name.match(/^(.*?)(?:\.([^.]*))?$/), label = name || 'Imported audio';
  if (!file.type.startsWith('video/')) return saveRecording(file, label, (ext || '').toLowerCase());
  // Keep just the sound of a video, such as an iPhone screen recording.
  say('Taking the sound from the video…');
  try {
    const buffer = await audioCtx().decodeAudioData(await file.arrayBuffer());
    await saveRecording(toWav(buffer, 0, buffer.duration), label, 'wav', buffer.duration);
  } catch { say("Couldn't find any sound in that video."); }
}
$('import').onclick = () => $('file').click();
$('file').onchange = () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (!file || (unsaved && !confirm('The last recording was not saved. Discard it?'))) return;
  importFile(file);
};
addEventListener('beforeunload', (e) => { if (recorder || unsaved || isUnsaved() || importing) e.preventDefault(); });

// ---- Controls ----
$('profile').onchange = () => { editing = false; showProfile($('profile').value); };
$('stop-all').onclick = () => stopSounds();
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) stopSounds(); });
$('find-sound').oninput = () => { renderSounds(); markPlaying(); };
$('find-recording').oninput = renderRecordings;
$('find-board').oninput = () => { renderBoard(); markPlaying(); };
$('find-available').oninput = renderAvailable;
$('edit-board').onclick = () => { editing = !editing; $('find-available').value = ''; renderBoard(); markPlaying(); };
$('new-profile').onclick = async () => {
  const profile = await createProfile();
  if (profile) { editing = true; showProfile(profile.id); }
};
$('rename-profile').onclick = () => {
  const profile = currentProfile(), name = prompt('Profile name', profile.name);
  if (name?.trim()) change('rename the profile', () => api('PATCH', 'profiles/' + profile.id, { name }));
};
$('delete-profile').onclick = () => {
  const profile = currentProfile();
  if (!confirm(`Delete the profile "${profile.name}"? Its sounds stay in your library.`)) return;
  editing = false;
  change('delete the profile', () => api('DELETE', 'profiles/' + profile.id));
};
$('snip-form').onsubmit = async (e) => {
  e.preventDefault();
  const label = $('snip-label').value.trim(), profileId = $('snip-profile').value;
  if (!label) { say('Name the sound first.'); return $('snip-label').focus(); }
  const { start, end, buffer, recording } = ed;
  $('snip-save').disabled = true;
  const { wav, clipStart, clipEnd } = withExtra(buffer, start, end);
  const query = new URLSearchParams({ label, recordingId: recording.id, start, end, clipStart, clipEnd, profileId });
  const sound = await change('save the sound', () => api('POST', 'sounds?' + query, wav));
  $('snip-save').disabled = false;
  if (!sound) return;
  $('snip-label').value = '';
  $('snip-label').blur(); // so the shortcuts work for the next snip
  say(`Saved "${sound.label}". Select another part to make the next one.`);
};

// Forget the selection, zoom and name. Saved sounds stay.
$('clear-snip').onclick = () => {
  resetSnip();
  $('snip-label').value = '';
  clearOrderNote();
};

$('edit-form').onsubmit = async (e) => {
  e.preventDefault();
  const label = $('edit-label').value.trim();
  if (!label) { say('Name the sound first.'); return $('edit-label').focus(); }
  const { sound, start, end } = ed;
  $('edit-save').disabled = true;
  const saved = await change('save the sound', () => api('PATCH', 'sounds/' + sound.id, { label, clipStart: start, clipEnd: end }));
  $('edit-save').disabled = false;
  if (saved && ed?.sound === sound) leaveEditor(cameFrom, `Saved "${saved.label}".`);
};
$('edit-cancel').onclick = () => leaveEditor(cameFrom);
$('rename-recording').onclick = () => renameRecording(ed.recording);
$('delete-recording').onclick = () => deleteRecording(ed.recording);

$('display-wave').append(waveSvg());
initSnip();
initCombine();
initFolder();
addEventListener('hashchange', route);
change('load your library', () => true).then((loaded) => {
  if (loaded && library.canTrash === undefined) say('The app was updated. Stop the server and run node server.js again, then reload.');
  else if (loaded) route();
});
