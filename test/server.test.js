const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createServer } = require('../server.js');

async function start(t, { legacy } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'soundboard-'));
  const dataDir = path.join(root, 'data'), legacyDir = path.join(root, 'sounds');
  if (legacy) {
    fs.mkdirSync(legacyDir);
    fs.writeFileSync(path.join(legacyDir, 'sounds.json'), JSON.stringify(legacy));
    legacy.forEach((s) => fs.writeFileSync(path.join(legacyDir, s.file), 'RIFFold'));
  }
  const open = async () => {
    const server = createServer({ dataDir, legacyDir });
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
const audio = Buffer.from('RIFFdata');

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
  assert.equal(await (await fetch(s.url(`/audio/sounds/${ids[0]}`))).text(), 'RIFFdata');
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
