// Import a whole folder of sound files into a profile. Doing it again only adds what is missing.
const SOUND_FILE = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|aiff?|caf|weba)$/i;
const isSoundFile = ({ name, type }) => !name.startsWith('.') && (SOUND_FILE.test(name) || type.startsWith('audio/'));
const labelFor = (fileName) => fileName.replace(/\.[^.]*$/, '').replace(/[_-]+/g, ' ').trim() || 'Imported sound';

// Recognizes a file by its contents, so it can be renamed or moved: its size and a 64-bit hash.
function fingerprintOf(bytes) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (const byte of bytes) {
    a = Math.imul(a ^ byte, 2654435761);
    b = Math.imul(b ^ byte, 1597334677);
  }
  const mix = (x, y) => Math.imul(x ^ (x >>> 16), 2246822507) ^ Math.imul(y ^ (y >>> 13), 3266489909);
  const hex = (n) => (n >>> 0).toString(16).padStart(8, '0');
  return `${bytes.length.toString(16)}-${hex(mix(a, b))}${hex(mix(b, a))}`;
}

let importing = false, stopping = false;
const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

async function importSounds(files, profileId) {
  const failed = [], ids = new Set(), added = new Set();
  await refresh();
  const known = new Map(library.sounds.filter((s) => s.fingerprint).map((s) => [s.fingerprint, s.id]));
  let done = 0;
  for (const file of files) {
    if (stopping) break;
    $('progress-text').textContent = `${done + 1} of ${files.length}: ${file.name}`;
    $('progress-bar').value = done++;
    try {
      const data = await file.arrayBuffer(), fingerprint = fingerprintOf(new Uint8Array(data));
      if (!known.has(fingerprint)) {
        const wav = toWav(await audioCtx().decodeAudioData(data), 0, Infinity);
        const sound = await api('POST', 'sounds?' + new URLSearchParams({ label: labelFor(file.name), fingerprint, profileId }), wav);
        known.set(fingerprint, sound.id);
        added.add(sound.id);
      }
      ids.add(known.get(fingerprint));
    } catch {
      failed.push(file.name); // skip a bad file, but stop if the server is gone
      await api('GET', 'library');
    }
  }
  // Sounds that were in the library but not on this profile
  await refresh();
  const profile = library.profiles.find((p) => p.id === profileId), missing = [...ids].filter((id) => profile && !profile.soundIds.includes(id));
  if (missing.length) await api('PATCH', 'profiles/' + profileId, { soundIds: [...profile.soundIds, ...missing] });
  const total = new Set([...added, ...missing]).size;
  return { total, had: done - failed.length - total, failed };
}

async function chooseFolder(chosen) {
  const files = chosen.filter(isSoundFile).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const folder = chosen[0]?.webkitRelativePath?.split('/')[0] || '';
  if (!files.length) return say('There are no sound files in that folder.');
  const dialog = $('import-dialog'), select = $('import-profile');
  $('import-title').textContent = folder ? `Import "${folder}"` : 'Import sounds';
  $('import-text').textContent = `${count(files.length, 'sound file')}. Any you've imported before won't be added twice.`;
  select.dataset.suggested = labelFor(folder + '.') === 'Imported sound' ? '' : folder;
  fillAddTo(select);
  const sameName = library.profiles.find((p) => labelFor(p.name + '.').toLowerCase() === labelFor(folder + '.').toLowerCase());
  select.value = select.dataset.chosen = sameName?.id ?? currentProfile()?.id ?? ALL;
  dialog.returnValue = '';
  dialog.showModal();
  await new Promise((resolve) => { dialog.onclose = resolve; });
  if (dialog.returnValue !== 'import') return;

  // The page is locked meanwhile, so nothing else changes the profile or loses its place.
  const profileId = select.value, progress = $('progress-dialog');
  importing = true;
  stopping = false;
  $('progress-bar').max = files.length;
  progress.showModal();
  let message;
  try {
    const { total, had, failed } = await importSounds(files, profileId);
    const parts = [stopping && 'Stopped.', `Added ${count(total, 'sound')}.`, had && `${had} ${had === 1 ? 'was' : 'were'} already there.`,
      failed.length && `Couldn't import ${failed.slice(0, 5).join(', ')}${failed.length > 5 ? ` and ${failed.length - 5} more` : ''}.`];
    message = parts.filter(Boolean).join(' ');
  } catch (err) {
    message = `The import stopped: ${err.message}. Import the folder again to add the rest.`;
  }
  await refresh().catch(() => {}); // show what was added, even if it stopped early
  importing = false;
  progress.close();
  if (unsaved) return; // keep the link to a recording that couldn't be saved
  if (ed) return say(message); // you were in an editor, so stay there
  showProfile(profileId);
  if (location.hash && location.hash !== '#board') leaveEditor('board', message);
  else say(message);
}
function initFolder() {
  if (document.documentElement.dataset.host === 'phone') { // it picks files instead of a folder
    $('folder').webkitdirectory = false;
    $('import-folder').textContent = 'Import sounds';
  }
  $('progress-dialog').oncancel = (e) => { e.preventDefault(); stopping = true; }; // Esc
  $('progress-stop').onclick = () => { stopping = true; };
  $('import-folder').onclick = () => $('folder').click();
  $('folder').onchange = () => {
    const files = [...$('folder').files];
    $('folder').value = '';
    if (files.length) chooseFolder(files);
  };
}

if (typeof module !== 'undefined') module.exports = { isSoundFile, labelFor, fingerprintOf };
