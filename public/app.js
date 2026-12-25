// Views, playback and recording. The waveform editor is in snip.js.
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
const soundsFrom = (recording) => library.sounds.filter((s) => s.recordingId === recording.id && s.end !== null);

async function api(method, path, body) {
  const res = await fetch('/api/' + path, { method, body: body === undefined || body instanceof Blob ? body : JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}
// Run a change, then show the library as it now is on disk.
async function change(what, action) {
  try {
    const result = await action();
    library = await api('GET', 'library');
    render();
    return result;
  } catch (err) { say(`Couldn't ${what}: ${err.message}`); }
}

// ---- Playing sounds: one at a time ----
const player = new Audio();
let playingId = null;
function markPlaying(id) {
  playingId = id;
  document.querySelectorAll('[data-sound]').forEach((b) => b.classList.toggle('playing', b.dataset.sound === id));
}
function stopPlayer() { player.pause(); markPlaying(null); }
player.onended = () => markPlaying(null);
function playSound(sound) {
  const wasPlaying = playingId === sound.id;
  stopPlayer();
  if (ed) { stopSnip(); draw(); }
  if (wasPlaying) return; // clicking a playing sound stops it
  player.src = '/audio/sounds/' + sound.id;
  markPlaying(sound.id);
  player.play().catch((err) => {
    if (err.name === 'AbortError') return; // another sound was clicked
    markPlaying(null);
    say("Couldn't play that sound: " + err.message);
  });
}
function soundButton(sound, className = '', text = sound.label) {
  const b = button(text, () => playSound(sound), { className });
  b.dataset.sound = sound.id;
  return b;
}

// ---- Profiles ----
const ALL = 'all';
const currentProfile = () => library.profiles.find((p) => p.id === $('profile').value);
function fillProfiles(select, extra) {
  const wanted = select.value || localStorage.getItem('profile');
  select.replaceChildren(...library.profiles.map((p) => new Option(p.name, p.id)), extra);
  select.value = [...select.options].some((o) => o.value === wanted) ? wanted : select.options[0].value;
}
function showProfile(id) {
  localStorage.setItem('profile', id);
  $('profile').value = $('snip-profile').value = id;
  render();
}
const setSounds = (profile, soundIds) => change('update the profile', () => api('PATCH', 'profiles/' + profile.id, { soundIds }));

function renderBoard() {
  const profile = currentProfile(), byId = new Map(library.sounds.map((s) => [s.id, s]));
  const sounds = profile ? profile.soundIds.map((id) => byId.get(id)) : library.sounds;
  const canEdit = editing && profile;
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
    const cell = el('div', {}, soundButton(sound, 'pad'));
    if (canEdit) {
      cell.append(el('div', { className: 'tools' },
        button('←', () => move(i, -1), { disabled: i === 0, ariaLabel: `Move ${sound.label} earlier` }),
        button('→', () => move(i, 1), { disabled: i === sounds.length - 1, ariaLabel: `Move ${sound.label} later` }),
        button('Remove', () => setSounds(profile, profile.soundIds.filter((id) => id !== sound.id)))));
    }
    return cell;
  }));
  if (!sounds.length) {
    $('grid').append(el('p', { className: 'muted', textContent: library.sounds.length
      ? 'This profile is empty. Click Edit to add sounds.'
      : 'No sounds yet. Click Record a tab to capture some audio, then snip sounds out of it.' }));
  }
  if (canEdit) {
    const others = library.sounds.filter((s) => !profile.soundIds.includes(s.id));
    $('available').replaceChildren(...others.map((s) => button('+ ' + s.label, () => setSounds(profile, [...profile.soundIds, s.id]))));
    if (!others.length) $('available').append(el('span', { className: 'muted', textContent: 'Every sound is already on this profile.' }));
  }
}

// ---- Lists ----
function rename(kind, item) {
  const label = prompt('New name', item.label);
  if (label?.trim()) change('rename it', () => api('PATCH', `${kind}/${item.id}`, { label }));
}
function soundRow(sound) {
  const recording = library.recordings.find((r) => r.id === sound.recordingId);
  const on = library.profiles.filter((p) => p.soundIds.includes(sound.id)).map((p) => p.name);
  const details = [sound.end !== null && `${(sound.end - sound.start).toFixed(2)} s`, recording && `from ${recording.label}`, on.length ? `on ${on.join(', ')}` : 'not on a profile'];
  const row = el('li', {},
    soundButton(sound, '', 'Play'),
    el('span', { className: 'name' }, sound.label, el('small', { textContent: details.filter(Boolean).join(' · ') })));
  if (recording && sound.end !== null) row.append(button('Show in recording', () => showRecording(recording, sound)));
  row.append(button('Rename', () => rename('sounds', sound)), button('Delete', () => {
    if (!confirm(`Delete "${sound.label}"? It will be removed from every profile.`)) return;
    if (playingId === sound.id) stopPlayer();
    change('delete it', () => api('DELETE', 'sounds/' + sound.id));
  }));
  return row;
}
function recordingRow(recording) {
  const count = soundsFrom(recording).length;
  const details = [recording.duration !== null && clock(recording.duration), new Date(recording.createdAt).toLocaleString(), `${count} sound${count === 1 ? '' : 's'}`];
  return el('li', {},
    el('span', { className: 'name' }, recording.label, el('small', { textContent: details.filter(Boolean).join(' · ') })),
    button('Snip sounds', () => showRecording(recording)),
    button('Rename', () => rename('recordings', recording)),
    button('Delete', () => {
      if (!confirm(`Delete the recording "${recording.label}"? Sounds you made from it are kept.`)) return;
      change('delete it', () => api('DELETE', 'recordings/' + recording.id));
    }));
}
function fillList(id, rows, empty) {
  $(id).replaceChildren(...(rows.length ? rows : [el('li', { className: 'muted', textContent: empty })]));
}

function render() {
  fillProfiles($('profile'), new Option('All sounds', ALL));
  fillProfiles($('snip-profile'), new Option('No profile', ALL));
  renderBoard();
  fillList('sound-list', library.sounds.map(soundRow), 'No sounds yet.');
  fillList('recording-list', library.recordings.map(recordingRow).reverse(), 'No recordings yet.');
  if (ed) {
    ed.recording = library.recordings.find((r) => r.id === ed.recording.id) ?? ed.recording;
    $('snip-title').textContent = ed.recording.label;
    fillList('snip-list', soundsFrom(ed.recording).map(soundRow), 'None yet. Select a part of the waveform, name it, and save.');
    draw();
  }
  markPlaying(playingId);
}

// ---- Views: #board, #sounds, #recordings, #snip/<recording id> ----
let handoff = null; // what to open next: { id, buffer, select, message }
let routeCount = 0;
function showRecording(recording, select, extra) {
  handoff = { id: recording.id, select, ...extra };
  if (location.hash === '#snip/' + recording.id) route();
  else location.hash = 'snip/' + recording.id;
}
async function route() {
  const turn = ++routeCount;
  const [view, id] = (location.hash.slice(1) || 'board').split('/');
  const name = $('view-' + view) ? view : 'board';
  document.querySelectorAll('main > section').forEach((s) => { s.hidden = s.id !== 'view-' + name; });
  document.querySelectorAll('nav a').forEach((a) => a.toggleAttribute('aria-current', a.hash === '#' + (name === 'snip' ? 'recordings' : name)));
  stopPlayer();
  say('');
  const { buffer: ready, select, message } = handoff && handoff.id === id ? handoff : {};
  handoff = null;
  const open = ed && ed.recording.id === id ? ed.buffer : null;
  if (name !== 'snip') return closeSnip();

  const recording = library.recordings.find((r) => r.id === id);
  if (!recording) { location.hash = 'recordings'; return; }
  let buffer = ready || open;
  if (!buffer) {
    closeSnip();
    $('view-snip').hidden = true;
    say('Loading recording…');
    try {
      const res = await fetch('/audio/recordings/' + id);
      if (!res.ok) throw new Error((await res.json()).error);
      buffer = await audioCtx().decodeAudioData(await res.arrayBuffer());
    } catch (err) {
      if (turn === routeCount) say(`Couldn't open that recording: ${err.message}`);
      return;
    }
    if (turn !== routeCount) return; // you moved on while it loaded
    $('view-snip').hidden = false;
  }
  const hasSound = openSnip(recording, buffer, select);
  $('snip-label').value = '';
  render();
  say(hasSound ? message || '' : 'This recording is silent. Check that "Also share tab audio" was on and the video was playing.');
  if (recording.duration === null) change('save its length', () => api('PATCH', 'recordings/' + id, { duration: buffer.duration }));
}

// ---- Recording and importing: save the whole thing first, snip after ----
let recorder = null, unsaved = null;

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

$('record').onclick = async () => {
  if (recorder) return recorder.stop();
  if (unsaved && !confirm('The last recording was not saved. Discard it?')) return;
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: true, // Chrome's picker needs video; only the audio is recorded
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      selfBrowserSurface: 'exclude',
    });
  } catch (err) {
    return say(err.name === 'NotAllowedError' ? 'Recording cancelled.' : "Couldn't record: " + err.message);
  }
  const release = () => stream.getTracks().forEach((t) => t.stop());
  const tracks = stream.getAudioTracks();
  if (!tracks.length) {
    release();
    return say('No audio was shared. Pick a Chrome tab and turn on "Also share tab audio".');
  }
  stopPlayer();
  if (ed) stopSnip();
  const chunks = [], startedAt = Date.now();
  const label = 'Recording ' + new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const tick = () => { $('record').textContent = `Stop recording ${clock((Date.now() - startedAt) / 1000)}`; };
  const timer = setInterval(tick, 500);
  recorder = new MediaRecorder(new MediaStream(tracks), { audioBitsPerSecond: 256000 });
  recorder.ondataavailable = (e) => chunks.push(e.data);
  recorder.onstop = () => { // also fires when you click Chrome's "Stop sharing"
    clearInterval(timer);
    release();
    recorder = null;
    $('record').textContent = 'Record a tab';
    $('record').className = 'primary';
    saveRecording(new Blob(chunks), label, 'webm', (Date.now() - startedAt) / 1000);
  };
  recorder.start(1000);
  $('record').className = 'recording';
  tick();
  say('Recording. Let the video play as long as you like, then come back and click Stop recording. You can snip out the parts you want afterwards.');
};

$('import').onclick = () => $('file').click();
$('file').onchange = () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (!file || (unsaved && !confirm('The last recording was not saved. Discard it?'))) return;
  const [, name, ext] = file.name.match(/^(.*?)(?:\.([^.]*))?$/);
  saveRecording(file, name || 'Imported audio', (ext || '').toLowerCase());
};
addEventListener('beforeunload', (e) => { if (recorder || unsaved) e.preventDefault(); });

// ---- Controls ----
$('profile').onchange = () => { editing = false; showProfile($('profile').value); };
$('edit-board').onclick = () => { editing = !editing; renderBoard(); markPlaying(playingId); };
$('new-profile').onclick = async () => {
  const name = prompt('Profile name');
  if (!name?.trim()) return;
  const profile = await change('create the profile', () => api('POST', 'profiles', { name }));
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
  const query = new URLSearchParams({ label, recordingId: recording.id, start, end, profileId });
  const sound = await change('save the sound', () => api('POST', 'sounds?' + query, toWav(buffer, start, end)));
  $('snip-save').disabled = false;
  if (!sound) return;
  $('snip-label').value = '';
  $('snip-label').blur(); // so the shortcuts work for the next snip
  say(`Saved "${sound.label}". Select another part to make the next one.`);
};

initSnip();
addEventListener('hashchange', route);
change('load your library', () => true).then((loaded) => { if (loaded) route(); });
