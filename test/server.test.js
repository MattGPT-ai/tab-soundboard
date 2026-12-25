const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createServer } = require('../server.js');

async function start(t, { legacy, trash } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'soundboard-'));
  const dataDir = path.join(root, 'data'), legacyDir = path.join(root, 'sounds');
  if (legacy) {
    fs.mkdirSync(legacyDir);
    fs.writeFileSync(path.join(legacyDir, 'sounds.json'), JSON.stringify(legacy));
    legacy.forEach((s) => fs.writeFileSync(path.join(legacyDir, s.file), 'RIFFold'));
  }
  const open = async () => {
    const server = createServer({ dataDir, legacyDir, trash });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return server;
  };
  let server = await open();
  const url = (p) => `http://127.0.0.1:${server.address().port}${p}`;
  t.after(() => { server.close(); server.closeAllConnections(); fs.rmSync(root, { recursive: true }); });
  return {
    dataDir, legacyDir, url,
    async call(method, p, body, headers) {
      const res = await fetch(url(p), { method, body: body && !Buffer.isBuffer(body) ? JSON.stringify(body) : body, headers });
      return { status: res.status, data: await res.json() };
    },
    async restart() { server.close(); server.closeAllConnections(); server = await open(); },
  };
}
// Mono 16-bit WAV at 100 Hz whose samples count up, so a cut is easy to check.
function wav(from, to) {
  const data = Buffer.from(Int16Array.from({ length: to - from }, (_, i) => from + i).buffer), h = Buffer.alloc(44);
  h.write('RIFF'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(100, 24);
  h.writeUInt32LE(200, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
const audio = wav(0, 150);
const bytes = async (url) => Buffer.from(await (await fetch(url)).arrayBuffer());

test('one recording can give several sounds, which outlive it', async (t) => {
  const s = await start(t);
  const rec = (await s.call('POST', '/api/recordings?label=Long+one&ext=webm&duration=60', audio)).data;
  const profile = (await s.call('GET', '/api/library')).data.profiles[0];
  const ids = [];
  for (const label of ['One', 'Two']) {
    const { status, data } = await s.call('POST', `/api/sounds?label=${label}&recordingId=${rec.id}&start=1&end=2.5&profileId=${profile.id}`, audio);
    assert.equal(status, 201);
    assert.deepEqual([data.recordingId, data.start, data.end], [rec.id, 1, 2.5]);
    ids.push(data.id);
  }
  await s.call('DELETE', `/api/recordings/${rec.id}`);
  const library = (await s.call('GET', '/api/library')).data;
  assert.equal(library.recordings.length, 0);
  assert.deepEqual(library.sounds.map((x) => x.recordingId), [null, null]);
  assert.deepEqual(library.profiles[0].soundIds, ids);
  assert.deepEqual(fs.readdirSync(path.join(s.dataDir, 'recordings')), []);
  assert.deepEqual(await bytes(s.url(`/audio/sounds/${ids[0]}`)), audio);
});

test('profiles share sounds, keep their order, and persist', async (t) => {
  const s = await start(t);
  const [a, b] = [(await s.call('POST', '/api/sounds?label=A', audio)).data.id, (await s.call('POST', '/api/sounds?label=B', audio)).data.id];
  const p = (await s.call('POST', '/api/profiles', { name: 'Party' })).data;
  await s.call('PATCH', `/api/profiles/${p.id}`, { soundIds: [b, a, a, 'nope'] });
  await s.restart();
  const saved = (await s.call('GET', '/api/library')).data.profiles.find((x) => x.id === p.id);
  assert.deepEqual(saved.soundIds, [b, a]);
  await s.call('DELETE', `/api/sounds/${b}`);
  assert.deepEqual((await s.call('GET', '/api/library')).data.profiles.find((x) => x.id === p.id).soundIds, [a]);
  await s.call('DELETE', `/api/profiles/${p.id}`);
  assert.equal((await s.call('GET', '/api/library')).data.sounds.length, 1);
});

test('first-version sounds are copied once, originals untouched', async (t) => {
  const s = await start(t, { legacy: [{ id: 'abc', label: 'Old', file: 'old-abc.wav' }] });
  const library = (await s.call('GET', '/api/library')).data;
  assert.equal(library.sounds[0].label, 'Old');
  assert.deepEqual(library.profiles[0].soundIds, ['abc']);
  await s.call('DELETE', '/api/sounds/abc');
  await s.restart();
  assert.equal((await s.call('GET', '/api/library')).data.sounds.length, 0);
  assert.ok(fs.existsSync(path.join(s.legacyDir, 'old-abc.wav')));
});

test('imported sounds remember their file', async (t) => {
  const s = await start(t), fingerprint = '1a-0123456789abcdef';
  const made = (await s.call('POST', `/api/sounds?label=A&fingerprint=${fingerprint}`, audio)).data;
  assert.equal(made.fingerprint, fingerprint);
  assert.equal((await s.call('PATCH', `/api/sounds/${made.id}`, { label: 'B', clipStart: 0, clipEnd: 1 })).data.fingerprint, fingerprint);
  assert.ok(!('fingerprint' in (await s.call('POST', '/api/sounds?label=C&fingerprint=nonsense', audio)).data));
});

test('bad requests are refused', async (t) => {
  const s = await start(t);
  assert.equal((await s.call('GET', '/api/library', undefined, { Origin: 'http://evil.example' })).status, 403);
  const status = await new Promise((resolve) => http.get(s.url('/api/library'), { headers: { Host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.equal(status, 403);
  assert.equal((await s.call('POST', '/api/sounds?label=', audio)).status, 400);
  assert.equal((await s.call('POST', '/api/recordings?label=Empty')).status, 400);
  assert.equal((await s.call('PATCH', '/api/profiles/nope', { name: 'x' })).status, 404);
  assert.equal((await s.call('GET', '/audio/sounds/..%2f..%2fserver.js')).status, 404);
  assert.equal((await s.call('GET', '/constructor')).status, 404);
  assert.deepEqual((await s.call('GET', '/api/library')).data.sounds, []);
});

test('a sound can be made shorter or longer after its recording is gone', async (t) => {
  const s = await start(t);
  const rec = (await s.call('POST', '/api/recordings?label=R', audio)).data;
  // The recording's 10 s to 20 s, cut to 15 s - 16 s
  const sound = (await s.call('POST', `/api/sounds?label=A&recordingId=${rec.id}&start=15&end=16&clipStart=5&clipEnd=6`, wav(1000, 2000))).data;
  const url = s.url(`/audio/sounds/${sound.id}`);
  assert.deepEqual(await bytes(url), wav(1500, 1600));
  await s.call('DELETE', `/api/recordings/${rec.id}`);
  const edited = (await s.call('PATCH', `/api/sounds/${sound.id}`, { label: 'B', clipStart: 4.5, clipEnd: 8 })).data;
  assert.deepEqual([edited.label, edited.start, edited.end, edited.clipStart, edited.clipEnd], ['B', 14.5, 18, 4.5, 8]);
  assert.deepEqual(await bytes(url), wav(1450, 1800));
  assert.equal((await s.call('PATCH', `/api/sounds/${sound.id}`, { clipStart: 3, clipEnd: 3 })).status, 400);
  assert.equal((await s.call('PATCH', `/api/sounds/${sound.id}`, { clipStart: 3 })).status, 400);
  assert.deepEqual(await bytes(url), wav(1450, 1800));
});

test('a combined sound keeps its recipe and its own audio', async (t) => {
  const s = await start(t);
  const profile = (await s.call('GET', '/api/library')).data.profiles[0];
  const body = (recipe, editable, finished) => Buffer.concat([Buffer.from(JSON.stringify({ editableBytes: editable.length, ...recipe }) + '\n'), editable, finished]);
  const recipe = {
    sources: [{ label: 'A', start: 0, end: 2 }, { label: 'B', start: 2, end: 3 }],
    pieces: [{ source: 1, start: 2, end: 2.5 }, { source: 0, start: 1, end: 2 }],
  };
  const made = await s.call('POST', `/api/combined?label=Mix&profileId=${profile.id}`, body(recipe, wav(0, 300), wav(0, 150)));
  assert.equal(made.status, 201);
  const { id, file } = made.data;
  assert.deepEqual({ sources: made.data.sources, pieces: made.data.pieces, clipStart: made.data.clipStart, clipEnd: made.data.clipEnd }, { ...recipe, clipStart: 0, clipEnd: 1.5 });
  assert.deepEqual(await bytes(s.url(`/audio/sounds/${id}`)), wav(0, 150));
  assert.deepEqual(await bytes(s.url(`/audio/editable/${id}`)), wav(0, 300));

  const changed = { ...recipe, pieces: [recipe.pieces[1]] };
  assert.equal((await s.call('PUT', `/api/combined/${id}?label=Shorter&file=${file}`, body(changed, wav(0, 300), wav(100, 200)))).status, 200);
  await s.restart();
  const library = (await s.call('GET', '/api/library')).data;
  assert.deepEqual([library.sounds[0].id, library.sounds[0].label, library.sounds[0].pieces], [id, 'Shorter', changed.pieces]);
  assert.deepEqual(library.profiles[0].soundIds, [id]);
  assert.notEqual(library.sounds[0].file, file);
  for (const dir of ['sounds', 'editable']) assert.deepEqual(fs.readdirSync(path.join(s.dataDir, dir)), [library.sounds[0].file]);

  // Another tab still has the first version open
  const files = () => ['sounds', 'editable'].map((dir) => fs.readdirSync(path.join(s.dataDir, dir)));
  const filesBefore = files();
  assert.equal((await s.call('PUT', `/api/combined/${id}?label=Stale&file=${file}`, body(recipe, wav(0, 300), wav(0, 150)))).status, 409);
  const race = await Promise.all(['X', 'Y'].map((label) => s.call('PUT', `/api/combined/${id}?label=${label}&file=${library.sounds[0].file}`, body(changed, wav(0, 300), wav(100, 200)))));
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  assert.deepEqual(files().map((list) => list.length), filesBefore.map((list) => list.length)); // the refused save left nothing behind
  assert.deepEqual(await bytes(s.url(`/audio/sounds/${id}`)), wav(100, 200));

  const refused = async (p, method, data) => assert.equal((await s.call(method, p, data)).status, 400);
  await refused(`/api/sounds/${id}`, 'PATCH', { clipStart: 0, clipEnd: 1 });
  assert.equal((await s.call('PATCH', `/api/sounds/${id}`, { label: 'Renamed' })).data.label, 'Renamed');
  const bad = (change) => refused('/api/combined?label=Bad', 'POST', body({ ...recipe, ...change }, wav(0, 300), wav(0, 150)));
  await bad({ pieces: [] });
  await bad({ pieces: [{ source: 5, start: 0, end: 1 }] });
  await bad({ pieces: [{ source: 0, start: 1, end: 2.5 }] }); // runs into the next source
  await bad({ pieces: [{ source: 0, start: 1, end: 1 }] });
  await bad({ sources: [{ label: 'A', start: 0, end: 9 }] });
  await bad({ editableBytes: 1e9 });
  await refused('/api/combined?label=Bad', 'POST', Buffer.from('nonsense'));
  const plain = (await s.call('POST', '/api/sounds?label=Plain', audio)).data;
  await refused(`/api/combined/${plain.id}?label=X`, 'PUT', body(recipe, wav(0, 300), wav(0, 150)));
  await s.call('DELETE', `/api/sounds/${id}`);
  assert.deepEqual(fs.readdirSync(path.join(s.dataDir, 'editable')), [plain.file]);
});

test('older sounds become editable without changing', async (t) => {
  const s = await start(t, { legacy: [{ id: 'abc', label: 'Old', file: 'old-abc.wav' }] });
  const before = await bytes(s.url('/audio/sounds/abc'));
  assert.equal((await s.call('PATCH', '/api/sounds/abc', { clipStart: 0, clipEnd: 1 })).status, 409);
  assert.equal((await s.call('PUT', '/api/sounds/abc?clipStart=1&clipEnd=2', wav(0, 500))).data.clipEnd, 2);
  assert.deepEqual(await bytes(s.url('/audio/sounds/abc')), before);
  assert.equal((await s.call('PATCH', '/api/sounds/abc', { clipStart: 1, clipEnd: 3 })).status, 200);
  assert.deepEqual(await bytes(s.url('/audio/sounds/abc')), wav(100, 300));
});

test('deleting can use the trash, and a failed trash changes nothing', async (t) => {
  const trashed = [];
  let broken = false;
  const s = await start(t, { trash: async (files) => {
    if (broken) throw new Error('expected by this test');
    files.forEach((f) => { trashed.push(path.basename(path.dirname(f))); fs.rmSync(f); });
  } });
  const add = async () => (await s.call('POST', '/api/sounds?label=A', audio)).data.id;
  const count = async () => (await s.call('GET', '/api/library')).data.sounds.length;
  assert.equal((await s.call('DELETE', `/api/sounds/${await add()}?trash=1`)).status, 200);
  assert.deepEqual(trashed, ['sounds', 'editable']);
  const id = await add();
  broken = true;
  t.mock.method(console, 'error', () => {});
  assert.equal((await s.call('DELETE', `/api/sounds/${id}?trash=1`)).status, 500);
  assert.equal(await count(), 1);
  assert.equal((await s.call('DELETE', `/api/sounds/${id}`)).status, 200); // for good
  assert.equal(await count(), 0);
  assert.deepEqual(fs.readdirSync(path.join(s.dataDir, 'editable')), []);
  assert.equal(trashed.length, 2);
});
