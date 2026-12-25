// Local server for the soundboard. No dependencies: `node server.js`
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const MAX_AUDIO = 2 * 1024 ** 3;
const MAX_SOUND = 512 * 1024 ** 2;
const MAX_JSON = 1024 ** 2;
const PAGES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/combine.js': ['combine.js', 'text/javascript; charset=utf-8'],
  '/snip.js': ['snip.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/fonts/archivo.woff2': ['fonts/archivo.woff2', 'font/woff2'],
  '/fonts/outfit.woff2': ['fonts/outfit.woff2', 'font/woff2'],
};

const fail = (status, message) => Object.assign(new Error(message), { status });
const newId = () => randomUUID().slice(0, 8);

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

// The command that moves files to the system trash, or null if there isn't one.
function systemTrash() {
  const command = process.platform === 'darwin' ? ['/usr/bin/trash'] : ['/usr/bin/gio', 'trash'];
  if (process.platform === 'win32' || !fs.existsSync(command[0])) return null;
  return (files) => promisify(execFile)(command[0], [...command.slice(1), ...files]);
}

// Cut a range out of a WAV made by the page (16-bit PCM with a plain 44-byte header).
function cutWav(wav, start, end) {
  if (wav.length <= 44 || wav.toString('latin1', 8, 16) !== 'WAVEfmt ' || wav.toString('latin1', 36, 40) !== 'data') {
    throw fail(400, 'Expected a WAV file');
  }
  const rate = wav.readUInt32LE(24), frameSize = wav.readUInt16LE(32);
  if (!rate || !frameSize) throw fail(400, 'Expected a WAV file');
  const frames = Math.floor((wav.length - 44) / frameSize);
  const from = Math.min(Math.round((start ?? 0) * rate), frames);
  const to = end === null ? frames : Math.min(Math.round(end * rate), frames);
  if (to <= from) throw fail(400, 'The end must be after the start');
  const header = Buffer.from(wav.subarray(0, 44)), data = wav.subarray(44 + from * frameSize, 44 + to * frameSize);
  header.writeUInt32LE(36 + data.length, 4);
  header.writeUInt32LE(data.length, 40);
  return { wav: Buffer.concat([header, data]), clipStart: from / rate, clipEnd: to / rate };
}
// A combined sound arrives as one line of JSON, { sources, pieces, editableBytes }, then two WAVs:
// the audio it is made from, and the finished sound. All times are seconds within the first WAV.
function readCombined(body) {
  const lineEnd = body.indexOf('\n');
  let recipe;
  try { recipe = JSON.parse(body.toString('utf8', 0, lineEnd)); } catch { throw fail(400, 'Invalid JSON'); }
  const { sources, pieces, editableBytes } = recipe ?? {};
  if (![sources, pieces].every((list) => Array.isArray(list) && list.length) || !Number.isInteger(editableBytes) || editableBytes < 0) {
    throw fail(400, 'A combined sound needs sources and pieces');
  }
  const split = lineEnd + 1 + editableBytes, editable = body.subarray(lineEnd + 1, split), wav = body.subarray(split);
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
function writeSafely(file, data) {
  fs.writeFileSync(file + '.part', data);
  fs.renameSync(file + '.part', file);
}

// library.json holds { recordings, sounds, profiles }; the audio sits next to it.
// editable/ has each sound with some extra audio on both sides, under the same file name,
// so it can be re-trimmed without its recording. clipStart and clipEnd are the cut within it.
// A sound with `pieces` is a combined one: editable/ has its sources end to end instead.
function openLibrary(dataDir, legacyDir) {
  const index = path.join(dataDir, 'library.json');
  const dirs = { recordings: path.join(dataDir, 'recordings'), sounds: path.join(dataDir, 'sounds'), editable: path.join(dataDir, 'editable') };
  Object.values(dirs).forEach((dir) => fs.mkdirSync(dir, { recursive: true }));

  const load = () => JSON.parse(fs.readFileSync(index, 'utf8'));
  function store(library) {
    writeSafely(index, JSON.stringify(library, null, 2) + '\n');
  }

  if (!fs.existsSync(index)) {
    // First run: bring over sounds saved by the first version, leaving the originals alone.
    const legacyIndex = legacyDir && path.join(legacyDir, 'sounds.json');
    const legacy = legacyIndex && fs.existsSync(legacyIndex) ? JSON.parse(fs.readFileSync(legacyIndex, 'utf8')) : [];
    const sounds = legacy.filter((s) => fs.existsSync(path.join(legacyDir, s.file)));
    sounds.forEach((s) => fs.copyFileSync(path.join(legacyDir, s.file), path.join(dirs.sounds, s.file)));
    store({
      recordings: [],
      sounds: sounds.map(({ id, label, file }) => ({ id, label, file, recordingId: null, start: null, end: null })),
      profiles: [{ id: newId(), name: 'Main', soundIds: sounds.map((s) => s.id) }],
    });
    if (sounds.length) console.log(`Copied ${sounds.length} sound(s) from ${legacyDir}`);
  }
  return { dirs, load, store };
}

async function readBody(req, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > max) throw fail(413, 'Request is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function readJson(req) {
  const data = await readBody(req, MAX_JSON);
  let body;
  try { body = JSON.parse(data); } catch { throw fail(400, 'Invalid JSON'); }
  if (!body || typeof body !== 'object') throw fail(400, 'Invalid JSON');
  return body;
}

// Stream to a temporary name so an interrupted upload never looks like a finished file.
async function saveAudio(req, file) {
  let size = 0;
  const limit = new Transform({
    transform(chunk, _enc, done) {
      size += chunk.length;
      done(size > MAX_AUDIO ? fail(413, 'Audio is too large') : null, chunk);
    },
  });
  try {
    await pipeline(req, limit, fs.createWriteStream(file + '.part'));
    if (!size) throw fail(400, 'No audio was sent');
    fs.renameSync(file + '.part', file);
  } catch (err) {
    fs.rmSync(file + '.part', { force: true });
    throw err;
  }
}

function json(res, status, data) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function createServer({ dataDir, legacyDir, trash = systemTrash() }) {
  const { dirs, load, store } = openLibrary(dataDir, legacyDir);

  function find(list, id) {
    const item = list.find((x) => x.id === id);
    if (!item) throw fail(404, 'Not found');
    return item;
  }

  // Remove audio files, either to the system trash or for good.
  async function discard(files, query) {
    const existing = files.filter((file) => fs.existsSync(file));
    if (query.get('trash') !== '1') return existing.forEach((file) => fs.rmSync(file));
    if (!trash) throw fail(400, 'There is no trash on this system');
    if (!existing.length) return;
    try { await trash(existing); } catch (err) {
      console.error(err);
      throw fail(500, 'The files could not be moved to the trash');
    }
  }

  // Each save uses new files, so an interrupted one can't pair a recipe with the wrong audio.
  function writeCombined(id, label, body) {
    const { editable, wav, clipEnd, sources, pieces } = readCombined(body);
    const file = fileName(label, `${id}-${newId()}`, 'wav');
    writeSafely(path.join(dirs.editable, file), editable);
    writeSafely(path.join(dirs.sounds, file), wav);
    return { label, file, clipStart: 0, clipEnd, sources, pieces };
  }

  const api = {
    'GET library': () => ({ ...load(), canTrash: Boolean(trash) }),

    async 'POST recordings'({ req, query }) {
      const id = newId();
      const label = cleanText(query.get('label'));
      const ext = /^[a-z0-9]{1,5}$/.test(query.get('ext')) ? query.get('ext') : 'webm';
      const recording = {
        id, label, file: fileName(label, id, ext),
        duration: seconds(query.get('duration')), createdAt: new Date().toISOString(),
      };
      await saveAudio(req, path.join(dirs.recordings, recording.file));
      const library = load();
      library.recordings.push(recording);
      store(library);
      return recording;
    },
    async 'PATCH recordings'({ req, id }) {
      const body = await readJson(req);
      const library = load();
      const recording = find(library.recordings, id);
      if ('label' in body) recording.label = cleanText(body.label);
      if ('duration' in body) recording.duration = seconds(body.duration);
      store(library);
      return recording;
    },
    async 'DELETE recordings'({ id, query }) { // sounds made from it are kept
      const { file } = find(load().recordings, id);
      await discard([path.join(dirs.recordings, file)], query);
      const library = load();
      const recording = find(library.recordings, id);
      library.recordings = library.recordings.filter((r) => r !== recording);
      library.sounds.forEach((s) => { if (s.recordingId === id) s.recordingId = null; });
      store(library);
      return recording;
    },

    // The body is the sound with extra audio around it; clipStart and clipEnd say where to cut.
    async 'POST sounds'({ req, query }) {
      const id = newId();
      const label = cleanText(query.get('label'));
      const body = await readBody(req, MAX_SOUND);
      const { wav, clipStart, clipEnd } = cutWav(body, seconds(query.get('clipStart')), seconds(query.get('clipEnd')));
      const sound = {
        id, label, file: fileName(label, id, 'wav'), recordingId: query.get('recordingId') || null,
        start: seconds(query.get('start')), end: seconds(query.get('end')), clipStart, clipEnd,
      };
      writeSafely(path.join(dirs.editable, sound.file), body);
      writeSafely(path.join(dirs.sounds, sound.file), wav);
      const library = load();
      if (!library.recordings.some((r) => r.id === sound.recordingId)) sound.recordingId = null;
      library.sounds.push(sound);
      library.profiles.find((p) => p.id === query.get('profileId'))?.soundIds.push(id);
      store(library);
      return sound;
    },
    async 'PATCH sounds'({ req, id }) {
      const body = await readJson(req);
      const library = load();
      const sound = find(library.sounds, id);
      if (sound.pieces && ('clipStart' in body || 'clipEnd' in body)) throw fail(400, 'Change the pieces of a combined sound instead');
      if ('label' in body) sound.label = cleanText(body.label);
      if ('clipStart' in body || 'clipEnd' in body) {
        const editable = path.join(dirs.editable, sound.file);
        if (!fs.existsSync(editable)) throw fail(409, 'This sound has no editable audio yet');
        const from = seconds(body.clipStart), to = seconds(body.clipEnd);
        if (from === null || to === null) throw fail(400, 'A start and end are required');
        const { wav, clipStart, clipEnd } = cutWav(fs.readFileSync(editable), from, to);
        if (sound.end !== null) { // keep its place in the recording in step
          sound.start = Math.max(0, sound.start + clipStart - sound.clipStart);
          sound.end += clipEnd - sound.clipEnd;
        }
        Object.assign(sound, { clipStart, clipEnd });
        writeSafely(path.join(dirs.sounds, sound.file), wav);
      }
      store(library);
      return sound;
    },
    // Add editable audio to a sound saved before sounds had any. The sound itself is unchanged.
    async 'PUT sounds'({ req, id, query }) {
      const body = await readBody(req, MAX_SOUND);
      const { clipStart, clipEnd } = cutWav(body, seconds(query.get('clipStart')), seconds(query.get('clipEnd')));
      const library = load();
      const sound = find(library.sounds, id);
      if (typeof sound.clipEnd === 'number') return sound;
      writeSafely(path.join(dirs.editable, sound.file), body);
      Object.assign(sound, { clipStart, clipEnd });
      store(library);
      return sound;
    },
    async 'DELETE sounds'({ id, query }) {
      const { file } = find(load().sounds, id);
      await discard([path.join(dirs.sounds, file), path.join(dirs.editable, file)], query);
      const library = load();
      const sound = find(library.sounds, id);
      library.sounds = library.sounds.filter((s) => s !== sound);
      library.profiles.forEach((p) => { p.soundIds = p.soundIds.filter((x) => x !== id); });
      store(library);
      return sound;
    },

    async 'POST combined'({ req, query }) {
      const id = newId(), label = cleanText(query.get('label'));
      const sound = { id, recordingId: null, start: null, end: null, ...writeCombined(id, label, await readBody(req, MAX_SOUND)) };
      const library = load();
      library.sounds.push(sound);
      library.profiles.find((p) => p.id === query.get('profileId'))?.soundIds.push(id);
      store(library);
      return sound;
    },
    async 'PUT combined'({ req, id, query }) {
      const label = cleanText(query.get('label')), body = await readBody(req, MAX_SOUND);
      const library = load();
      const sound = find(library.sounds, id), oldFile = sound.file;
      if (!sound.pieces) throw fail(400, 'This is not a combined sound');
      Object.assign(sound, writeCombined(id, label, body));
      store(library);
      for (const dir of [dirs.sounds, dirs.editable]) fs.rmSync(path.join(dir, oldFile), { force: true });
      return sound;
    },

    async 'POST profiles'({ req }) {
      const profile = { id: newId(), name: cleanText((await readJson(req)).name, 'name'), soundIds: [] };
      const library = load();
      library.profiles.push(profile);
      store(library);
      return profile;
    },
    async 'PATCH profiles'({ req, id }) {
      const body = await readJson(req);
      const library = load();
      const profile = find(library.profiles, id);
      if ('name' in body) profile.name = cleanText(body.name, 'name');
      if ('soundIds' in body) {
        if (!Array.isArray(body.soundIds)) throw fail(400, 'soundIds must be a list');
        const known = new Set(library.sounds.map((s) => s.id));
        profile.soundIds = [...new Set(body.soundIds)].filter((x) => known.has(x));
      }
      store(library);
      return profile;
    },
    'DELETE profiles'({ id }) { // the sounds themselves are kept
      const library = load();
      const profile = find(library.profiles, id);
      library.profiles = library.profiles.filter((p) => p !== profile);
      store(library);
      return profile;
    },
  };

  async function handle(req, res) {
    // Only answer our own page, so other websites can't read or change the library.
    const { port } = server.address();
    const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
    const { host, origin } = req.headers;
    if (!hosts.includes(host) || (origin && !hosts.some((h) => origin === `http://${h}`))) {
      throw fail(403, 'Forbidden');
    }
    const url = new URL(req.url, `http://${host}`);
    const [, root, kind, name] = url.pathname.split('/');

    if (req.method === 'GET' && Object.hasOwn(PAGES, url.pathname)) {
      const [file, type] = PAGES[url.pathname];
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      return res.end(fs.readFileSync(path.join(__dirname, 'public', file)));
    }
    if (req.method === 'GET' && root === 'audio' && Object.hasOwn(dirs, kind)) {
      const item = find(load()[kind === 'editable' ? 'sounds' : kind], name);
      const file = path.join(dirs[kind], item.file);
      if (!fs.existsSync(file)) throw fail(404, 'The audio file is missing');
      res.writeHead(200, {
        'Content-Type': kind === 'recordings' ? 'application/octet-stream' : 'audio/wav',
        'Content-Length': fs.statSync(file).size,
        'X-Content-Type-Options': 'nosniff',
      });
      return pipeline(fs.createReadStream(file), res).catch(() => {}); // the browser may cancel
    }
    if (root === 'api') {
      const route = `${req.method} ${kind}`;
      const needsId = ['PATCH', 'PUT', 'DELETE'].includes(req.method);
      if (Object.hasOwn(api, route) && needsId === Boolean(name)) {
        const result = await api[route]({ req, id: name, query: url.searchParams });
        return json(res, req.method === 'POST' ? 201 : 200, result);
      }
    }
    throw fail(404, 'Not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!err.status) console.error(err);
      json(res, err.status || 500, { error: err.status ? err.message : 'Server error' });
    });
  });
  server.requestTimeout = 0; // long recordings can take a while to save
  return server;
}

module.exports = { createServer };

if (require.main === module) {
  const port = Number(process.env.PORT) || 4444;
  createServer({
    dataDir: process.env.DATA_DIR || path.join(__dirname, 'data'),
    legacyDir: path.join(__dirname, 'sounds'),
  })
    .on('error', (err) => {
      console.error(err.code === 'EADDRINUSE' ? `Port ${port} is in use. Stop the other server, or set PORT.` : err);
      process.exit(1);
    })
    .listen(port, '127.0.0.1', () => console.log(`Soundboard: http://localhost:${port}`));
}
