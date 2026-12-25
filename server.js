// Local server for the soundboard. No dependencies: `node server.js`
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createLibrary, newLibrary, fail } = require('./public/library.js');

const MAX_AUDIO = 2 * 1024 ** 3;
const MAX_SOUND = 512 * 1024 ** 2;
const MAX_JSON = 1024 ** 2;
const PAGES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/combine.js': ['combine.js', 'text/javascript; charset=utf-8'],
  '/folder.js': ['folder.js', 'text/javascript; charset=utf-8'],
  '/snip.js': ['snip.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/fonts/archivo.woff2': ['fonts/archivo.woff2', 'font/woff2'],
  '/fonts/outfit.woff2': ['fonts/outfit.woff2', 'font/woff2'],
};

// The command that moves files to the system trash, or null if there isn't one.
function systemTrash() {
  const command = process.platform === 'darwin' ? ['/usr/bin/trash'] : ['/usr/bin/gio', 'trash'];
  if (process.platform === 'win32' || !fs.existsSync(command[0])) return null;
  return (files) => promisify(execFile)(command[0], [...command.slice(1), ...files]);
}

function writeSafely(file, data) {
  fs.writeFileSync(file + '.part', data);
  fs.renameSync(file + '.part', file);
}

// Keeps the library in dataDir: library.json, with the audio in folders next to it.
function fileStorage(dataDir, legacyDir, trash) {
  const index = path.join(dataDir, 'library.json');
  const place = (folder, file) => path.join(dataDir, folder, file);
  ['recordings', 'sounds', 'editable'].forEach((folder) => fs.mkdirSync(path.join(dataDir, folder), { recursive: true }));

  const storage = {
    canTrash: Boolean(trash),
    place,
    readIndex: () => (fs.existsSync(index) ? JSON.parse(fs.readFileSync(index, 'utf8')) : null),
    writeIndex: (library) => writeSafely(index, JSON.stringify(library, null, 2) + '\n'),
    read: (folder, file) => (fs.existsSync(place(folder, file)) ? fs.readFileSync(place(folder, file)) : null),
    write: (folder, file, bytes) => writeSafely(place(folder, file), bytes),
    async discard(files, toTrash) {
      const existing = files.map(([folder, file]) => place(folder, file)).filter((file) => fs.existsSync(file));
      if (!toTrash) return existing.forEach((file) => fs.rmSync(file));
      if (!trash) throw fail(400, 'There is no trash on this system');
      if (!existing.length) return;
      try { await trash(existing); } catch (err) {
        console.error(err);
        throw fail(500, 'The files could not be moved to the trash');
      }
    },
  };

  if (!fs.existsSync(index)) {
    // First run: bring over sounds saved by the first version, leaving the originals alone.
    const legacyIndex = legacyDir && path.join(legacyDir, 'sounds.json');
    const legacy = legacyIndex && fs.existsSync(legacyIndex) ? JSON.parse(fs.readFileSync(legacyIndex, 'utf8')) : [];
    const sounds = legacy.filter((s) => fs.existsSync(path.join(legacyDir, s.file)));
    sounds.forEach((s) => fs.copyFileSync(path.join(legacyDir, s.file), place('sounds', s.file)));
    storage.writeIndex(newLibrary(sounds.map(({ id, label, file }) => ({ id, label, file, recordingId: null, start: null, end: null }))));
    if (sounds.length) console.log(`Copied ${sounds.length} sound(s) from ${legacyDir}`);
  }
  return storage;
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
  const storage = fileStorage(dataDir, legacyDir, trash);
  const library = createLibrary(storage);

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
    if (req.method === 'GET' && root === 'audio') {
      const file = storage.place(...await library.locate(kind, name));
      if (!fs.existsSync(file)) throw fail(404, 'The audio file is missing');
      res.writeHead(200, {
        'Content-Type': kind === 'recordings' ? 'application/octet-stream' : 'audio/wav',
        'Content-Length': fs.statSync(file).size,
        'X-Content-Type-Options': 'nosniff',
      });
      return pipeline(fs.createReadStream(file), res).catch(() => {}); // the browser may cancel
    }
    if (root === 'api') {
      const result = await library.run(req.method, kind, name, url.searchParams, {
        json: () => readJson(req),
        bytes: () => readBody(req, MAX_SOUND),
        save: (folder, file) => saveAudio(req, storage.place(folder, file)),
      });
      return json(res, req.method === 'POST' ? 201 : 200, result);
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
