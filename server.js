// Local server for the soundboard. No dependencies: `node server.js`
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');

const MAX_AUDIO = 2 * 1024 ** 3;
const MAX_JSON = 1024 ** 2;
const PAGES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/snip.js': ['snip.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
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

// library.json holds { recordings, sounds, profiles }; the audio sits next to it.
function openLibrary(dataDir, legacyDir) {
  const index = path.join(dataDir, 'library.json');
  const dirs = { recordings: path.join(dataDir, 'recordings'), sounds: path.join(dataDir, 'sounds') };
  Object.values(dirs).forEach((dir) => fs.mkdirSync(dir, { recursive: true }));

  const load = () => JSON.parse(fs.readFileSync(index, 'utf8'));
  function store(library) {
    fs.writeFileSync(index + '.tmp', JSON.stringify(library, null, 2) + '\n');
    fs.renameSync(index + '.tmp', index);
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

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > MAX_JSON) throw fail(413, 'Request is too large');
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks)); } catch { throw fail(400, 'Invalid JSON'); }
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

function createServer({ dataDir, legacyDir }) {
  const { dirs, load, store } = openLibrary(dataDir, legacyDir);

  function find(list, id) {
    const item = list.find((x) => x.id === id);
    if (!item) throw fail(404, 'Not found');
    return item;
  }

  const api = {
    'GET library': () => load(),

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
    'DELETE recordings'({ id }) { // sounds made from it are kept
      const library = load();
      const recording = find(library.recordings, id);
      library.recordings = library.recordings.filter((r) => r !== recording);
      library.sounds.forEach((s) => { if (s.recordingId === id) s.recordingId = null; });
      store(library);
      fs.rmSync(path.join(dirs.recordings, recording.file), { force: true });
      return recording;
    },

    async 'POST sounds'({ req, query }) {
      const id = newId();
      const label = cleanText(query.get('label'));
      const sound = {
        id, label, file: fileName(label, id, 'wav'), recordingId: query.get('recordingId') || null,
        start: seconds(query.get('start')), end: seconds(query.get('end')),
      };
      await saveAudio(req, path.join(dirs.sounds, sound.file));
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
      sound.label = cleanText(body.label);
      store(library);
      return sound;
    },
    'DELETE sounds'({ id }) {
      const library = load();
      const sound = find(library.sounds, id);
      library.sounds = library.sounds.filter((s) => s !== sound);
      library.profiles.forEach((p) => { p.soundIds = p.soundIds.filter((x) => x !== id); });
      store(library);
      fs.rmSync(path.join(dirs.sounds, sound.file), { force: true });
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
      const item = find(load()[kind], name);
      const file = path.join(dirs[kind], item.file);
      if (!fs.existsSync(file)) throw fail(404, 'The audio file is missing');
      res.writeHead(200, {
        'Content-Type': kind === 'sounds' ? 'audio/wav' : 'application/octet-stream',
        'Content-Length': fs.statSync(file).size,
        'X-Content-Type-Options': 'nosniff',
      });
      return pipeline(fs.createReadStream(file), res).catch(() => {}); // the browser may cancel
    }
    if (root === 'api') {
      const route = `${req.method} ${kind}`;
      const needsId = req.method === 'PATCH' || req.method === 'DELETE';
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
