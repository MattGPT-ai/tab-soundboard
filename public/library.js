// The library's rules: recordings, sounds and profiles, and what can be done to them.
// Shared by the server and the iPhone app, which each supply `storage`:
//   readIndex(), writeIndex(library)      the list of everything, or null if there is none yet
//   read(folder, file), write(folder, file, bytes)      Uint8Array, or null if missing
//   discard([[folder, file], ...], toTrash), canTrash
// Folders: recordings/, sounds/, and editable/, which has each sound with some extra audio on
// both sides, under the same file name, so it can be re-trimmed without its recording.
// clipStart and clipEnd are the cut within it. A sound with `pieces` is a combined one:
// editable/ has its sources end to end instead.
(function (root) {
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const newId = () => [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('');

  function cleanText(value, name = 'label') {
    const text = typeof value === 'string' ? value.trim().slice(0, 100) : '';
    if (!text) throw fail(400, `A ${name} is required`);
    return text;
  }
  function seconds(value) {
    const n = value === null || value === undefined || value === '' ? NaN : Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  function fileName(label, id, ext) {
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    return `${slug || 'audio'}-${id}.${ext}`;
  }
  function find(list, id) {
    const item = list.find((x) => x.id === id);
    if (!item) throw fail(404, 'Not found');
    return item;
  }

  // Cut a range out of a WAV made by the page (16-bit PCM with a plain 44-byte header).
  function cutWav(wav, start, end) {
    const text = (from, to) => String.fromCharCode(...wav.subarray(from, to));
    if (wav.length <= 44 || text(8, 16) !== 'WAVEfmt ' || text(36, 40) !== 'data') throw fail(400, 'Expected a WAV file');
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    const rate = view.getUint32(24, true), frameSize = view.getUint16(32, true);
    if (!rate || !frameSize) throw fail(400, 'Expected a WAV file');
    const frames = Math.floor((wav.length - 44) / frameSize);
    const from = Math.min(Math.round((start ?? 0) * rate), frames);
    const to = end === null ? frames : Math.min(Math.round(end * rate), frames);
    if (to <= from) throw fail(400, 'The end must be after the start');
    const size = (to - from) * frameSize, cut = new Uint8Array(44 + size);
    cut.set(wav.subarray(0, 44));
    cut.set(wav.subarray(44 + from * frameSize, 44 + to * frameSize), 44);
    const header = new DataView(cut.buffer);
    header.setUint32(4, 36 + size, true);
    header.setUint32(40, size, true);
    return { wav: cut, clipStart: from / rate, clipEnd: to / rate };
  }

  // A combined sound arrives as one line of JSON, { sources, pieces, editableBytes }, then two WAVs:
  // the audio it is made from, and the finished sound. All times are seconds within the first WAV.
  function readCombined(bytes) {
    const lineEnd = bytes.indexOf(10);
    let recipe;
    try { recipe = JSON.parse(new TextDecoder().decode(bytes.subarray(0, Math.max(0, lineEnd)))); } catch { throw fail(400, 'Invalid JSON'); }
    const { sources, pieces, editableBytes } = recipe ?? {};
    if (![sources, pieces].every((list) => Array.isArray(list) && list.length) || !Number.isInteger(editableBytes) || editableBytes < 0) {
      throw fail(400, 'A combined sound needs sources and pieces');
    }
    const split = lineEnd + 1 + editableBytes, editable = bytes.subarray(lineEnd + 1, split), wav = bytes.subarray(split);
    const range = (item, from, to) => {
      const start = seconds(item?.start), end = seconds(item?.end), slack = 0.001;
      if (start === null || end === null || end <= start || start < from - slack || end > to + slack) throw fail(400, 'A piece is outside its audio');
      return { start, end };
    };
    const total = cutWav(editable, 0, null).clipEnd;
    const cleanSources = sources.map((s) => ({ label: cleanText(s?.label), ...range(s, 0, total) }));
    const cleanPieces = pieces.map((p) => {
      const source = Number.isInteger(p?.source) && cleanSources[p.source];
      if (!source) throw fail(400, 'A piece has no source');
      return { source: p.source, ...range(p, source.start, source.end) };
    });
    return { editable, wav, clipEnd: cutWav(wav, 0, null).clipEnd, sources: cleanSources, pieces: cleanPieces };
  }

  const newLibrary = (sounds = []) => ({
    recordings: [], sounds, profiles: [{ id: newId(), name: 'Main', soundIds: sounds.map((s) => s.id) }],
  });

  function createLibrary(storage) {
    // One change at a time, so two never overwrite each other.
    let queue = Promise.resolve();
    function inTurn(action) {
      const result = queue.then(action);
      queue = result.catch(() => {});
      return result;
    }
    async function read() {
      const saved = await storage.readIndex();
      if (saved) return saved;
      const library = newLibrary();
      await storage.writeIndex(library);
      return library;
    }
    const load = () => inTurn(read);
    const update = (change) => inTurn(async () => {
      const library = await read(), result = await change(library);
      await storage.writeIndex(library);
      return result;
    });

    // Each save uses new files, so an interrupted one can't pair a recipe with the wrong audio.
    async function writeCombined(id, label, body) {
      const { editable, wav, clipEnd, sources, pieces } = readCombined(await body.bytes());
      const file = fileName(label, `${id}-${newId()}`, 'wav');
      await storage.write('editable', file, editable);
      await storage.write('sounds', file, wav);
      return { label, file, clipStart: 0, clipEnd, sources, pieces };
    }

    // `body` can be read with json(), bytes(), or save(folder, file) for audio of any size.
    const actions = {
      'GET library': async () => ({ ...await load(), canTrash: storage.canTrash }),

      async 'POST recordings'({ body, query }) {
        const id = newId(), label = cleanText(query.get('label'));
        const ext = /^[a-z0-9]{1,5}$/.test(query.get('ext')) ? query.get('ext') : 'webm';
        const recording = {
          id, label, file: fileName(label, id, ext),
          duration: seconds(query.get('duration')), createdAt: new Date().toISOString(),
        };
        await body.save('recordings', recording.file);
        await update((library) => { library.recordings.push(recording); });
        return recording;
      },
      async 'PATCH recordings'({ body, id }) {
        const changes = await body.json();
        return update((library) => {
          const recording = find(library.recordings, id);
          if ('label' in changes) recording.label = cleanText(changes.label);
          if ('duration' in changes) recording.duration = seconds(changes.duration);
          return recording;
        });
      },
      'DELETE recordings': ({ id, query }) => update(async (library) => { // sounds made from it are kept
        const recording = find(library.recordings, id);
        await storage.discard([['recordings', recording.file]], query.get('trash') === '1');
        library.recordings = library.recordings.filter((r) => r !== recording);
        library.sounds.forEach((s) => { if (s.recordingId === id) s.recordingId = null; });
        return recording;
      }),

      // The body is the sound with extra audio around it; clipStart and clipEnd say where to cut.
      async 'POST sounds'({ body, query }) {
        const id = newId(), label = cleanText(query.get('label')), audio = await body.bytes();
        const { wav, clipStart, clipEnd } = cutWav(audio, seconds(query.get('clipStart')), seconds(query.get('clipEnd')));
        const sound = {
          id, label, file: fileName(label, id, 'wav'), recordingId: query.get('recordingId') || null,
          start: seconds(query.get('start')), end: seconds(query.get('end')), clipStart, clipEnd,
        };
        // Which file it was imported from, so importing that file again can be skipped
        if (/^[0-9a-f]+-[0-9a-f]{16}$/.test(query.get('fingerprint'))) sound.fingerprint = query.get('fingerprint');
        await storage.write('editable', sound.file, audio);
        await storage.write('sounds', sound.file, wav);
        return update((library) => {
          if (!library.recordings.some((r) => r.id === sound.recordingId)) sound.recordingId = null;
          library.sounds.push(sound);
          library.profiles.find((p) => p.id === query.get('profileId'))?.soundIds.push(id);
          return sound;
        });
      },
      async 'PATCH sounds'({ body, id }) {
        const changes = await body.json();
        return update(async (library) => {
          const sound = find(library.sounds, id);
          if (sound.pieces && ('clipStart' in changes || 'clipEnd' in changes)) throw fail(400, 'Change the pieces of a combined sound instead');
          if ('label' in changes) sound.label = cleanText(changes.label);
          if (!('clipStart' in changes || 'clipEnd' in changes)) return sound;
          const audio = await storage.read('editable', sound.file);
          if (!audio) throw fail(409, 'This sound has no editable audio yet');
          const from = seconds(changes.clipStart), to = seconds(changes.clipEnd);
          if (from === null || to === null) throw fail(400, 'A start and end are required');
          const { wav, clipStart, clipEnd } = cutWav(audio, from, to);
          if (sound.end !== null) { // keep its place in the recording in step
            sound.start = Math.max(0, sound.start + clipStart - sound.clipStart);
            sound.end += clipEnd - sound.clipEnd;
          }
          await storage.write('sounds', sound.file, wav);
          return Object.assign(sound, { clipStart, clipEnd });
        });
      },
      // Add editable audio to a sound saved before sounds had any. The sound itself is unchanged.
      async 'PUT sounds'({ body, id, query }) {
        const audio = await body.bytes();
        const { clipStart, clipEnd } = cutWav(audio, seconds(query.get('clipStart')), seconds(query.get('clipEnd')));
        return update(async (library) => {
          const sound = find(library.sounds, id);
          if (typeof sound.clipEnd === 'number') return sound;
          await storage.write('editable', sound.file, audio);
          return Object.assign(sound, { clipStart, clipEnd });
        });
      },
      'DELETE sounds': ({ id, query }) => update(async (library) => {
        const sound = find(library.sounds, id);
        await storage.discard([['sounds', sound.file], ['editable', sound.file]], query.get('trash') === '1');
        library.sounds = library.sounds.filter((s) => s !== sound);
        library.profiles.forEach((p) => { p.soundIds = p.soundIds.filter((x) => x !== id); });
        return sound;
      }),

      async 'POST combined'({ body, query }) {
        const id = newId(), label = cleanText(query.get('label'));
        const sound = { id, recordingId: null, start: null, end: null, ...await writeCombined(id, label, body) };
        return update((library) => {
          library.sounds.push(sound);
          library.profiles.find((p) => p.id === query.get('profileId'))?.soundIds.push(id);
          return sound;
        });
      },
      async 'PUT combined'({ body, id, query }) {
        const label = cleanText(query.get('label'));
        // `file` is the version that was opened, so that saving can't undo changes made in another tab.
        const oldFile = query.get('file');
        const findOpened = (library) => {
          const sound = find(library.sounds, id);
          if (!sound.pieces) throw fail(400, 'This is not a combined sound');
          if (sound.file !== oldFile) throw fail(409, 'it was changed in another tab. Cancel, then open it again');
          return sound;
        };
        findOpened(await load());
        const saved = await writeCombined(id, label, body);
        const remove = (file) => storage.discard([['sounds', file], ['editable', file]], false).catch(console.error); // leftovers do no harm
        let opened;
        const sound = await update((library) => {
          opened = findOpened(library);
          return Object.assign(opened, saved);
        }).catch(async (err) => {
          if (!opened) await remove(saved.file); // changed or deleted meanwhile, so nothing uses the new files
          throw err;
        });
        await remove(oldFile);
        return sound;
      },

      async 'POST profiles'({ body }) {
        const profile = { id: newId(), name: cleanText((await body.json()).name, 'name'), soundIds: [] };
        await update((library) => { library.profiles.push(profile); });
        return profile;
      },
      async 'PATCH profiles'({ body, id }) {
        const changes = await body.json();
        return update((library) => {
          const profile = find(library.profiles, id);
          if ('name' in changes) profile.name = cleanText(changes.name, 'name');
          if ('soundIds' in changes) {
            if (!Array.isArray(changes.soundIds)) throw fail(400, 'soundIds must be a list');
            const known = new Set(library.sounds.map((s) => s.id));
            profile.soundIds = [...new Set(changes.soundIds)].filter((x) => known.has(x));
          }
          return profile;
        });
      },
      'DELETE profiles': ({ id }) => update((library) => { // the sounds themselves are kept
        const profile = find(library.profiles, id);
        library.profiles = library.profiles.filter((p) => p !== profile);
        return profile;
      }),
    };

    return {
      run(method, kind, id, query, body) {
        const name = `${method} ${kind}`, needsId = ['PATCH', 'PUT', 'DELETE'].includes(method);
        if (!Object.hasOwn(actions, name) || needsId !== Boolean(id)) throw fail(404, 'Not found');
        return actions[name]({ id, query, body });
      },
      // Where an item's audio is: [folder, file]
      async locate(folder, id) {
        if (!['recordings', 'sounds', 'editable'].includes(folder)) throw fail(404, 'Not found');
        return [folder, find((await load())[folder === 'recordings' ? 'recordings' : 'sounds'], id).file];
      },
    };
  }

  const exported = { createLibrary, newLibrary, fail };
  if (typeof module === 'object') module.exports = exported;
  else root.soundLibrary = exported;
}(globalThis));
