// Tiny local server for the soundboard. No dependencies: `node server.js`
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const PORT = Number(process.env.PORT) || 4444;
const SOUNDS_DIR = process.env.SOUNDS_DIR || path.join(__dirname, 'sounds');
const INDEX = path.join(SOUNDS_DIR, 'sounds.json'); // [{ id, label, file }]
const PAGE = path.join(__dirname, 'public', 'index.html');
const MAX_BYTES = 200 * 1024 * 1024;

fs.mkdirSync(SOUNDS_DIR, { recursive: true });

const load = () => (fs.existsSync(INDEX) ? JSON.parse(fs.readFileSync(INDEX, 'utf8')) : []);
function store(sounds) {
  fs.writeFileSync(INDEX + '.tmp', JSON.stringify(sounds, null, 2) + '\n');
  fs.renameSync(INDEX + '.tmp', INDEX);
}

const fail = (status, message) => Object.assign(new Error(message), { status });

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BYTES) throw fail(413, 'Clip is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function cleanLabel(value) {
  const label = String(value ?? '').trim().slice(0, 100);
  if (!label) throw fail(400, 'A label is required');
  return label;
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

async function handle(req, res) {
  // Only answer our own page, so other websites can't read or change the board.
  const hosts = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
  const { host, origin } = req.headers;
  if (!hosts.includes(host) || (origin && !hosts.some((h) => origin === `http://${h}`))) {
    throw fail(403, 'Forbidden');
  }

  const url = new URL(req.url, `http://${host}`);
  const [, root, name, id] = url.pathname.split('/');

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(fs.readFileSync(PAGE));
  }

  if (req.method === 'GET' && root === 'sounds') {
    const sound = load().find((s) => s.file === name);
    if (!sound) throw fail(404, 'Not found');
    const data = fs.readFileSync(path.join(SOUNDS_DIR, sound.file));
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': data.length });
    return res.end(data);
  }

  if (root === 'api' && name === 'sounds') {
    if (req.method === 'GET' && !id) return json(res, 200, load());

    if (req.method === 'POST' && !id) {
      const label = cleanLabel(url.searchParams.get('label'));
      const data = await readBody(req);
      if (data.toString('latin1', 0, 4) !== 'RIFF') throw fail(400, 'Expected a WAV file');
      const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
      const newId = randomUUID().slice(0, 8);
      const sound = { id: newId, label, file: `${slug || 'sound'}-${newId}.wav` };
      fs.writeFileSync(path.join(SOUNDS_DIR, sound.file), data);
      store([...load(), sound]);
      return json(res, 201, sound);
    }

    if (id && (req.method === 'PATCH' || req.method === 'DELETE')) {
      const body = await readBody(req);
      const sounds = load();
      const sound = sounds.find((s) => s.id === id);
      if (!sound) throw fail(404, 'Not found');
      if (req.method === 'PATCH') {
        let patch;
        try { patch = JSON.parse(body); } catch { throw fail(400, 'Invalid JSON'); }
        sound.label = cleanLabel(patch?.label);
        store(sounds);
      } else {
        store(sounds.filter((s) => s !== sound));
        fs.rmSync(path.join(SOUNDS_DIR, sound.file), { force: true });
      }
      return json(res, 200, sound);
    }
  }
  throw fail(404, 'Not found');
}

http
  .createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!err.status) console.error(err);
      json(res, err.status || 500, { error: err.status ? err.message : 'Server error' });
    });
  })
  .listen(PORT, '127.0.0.1', () => console.log(`Soundboard: http://localhost:${PORT}`));
