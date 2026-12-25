// Loaded only by the iPhone app, before the page: runs the shared library rules right here,
// keeping files through the app (see ios/App/LocalFiles.swift) instead of a server.
(() => {
  const root = document.documentElement;
  root.dataset.host = 'phone';
  const { createLibrary, fail } = window.soundLibrary;

  async function file(method, path, body) {
    const res = await fetch('/files/' + path, { method, body });
    if (res.status === 404) return null;
    if (!res.ok) throw fail(500, `The phone couldn't ${method === 'GET' ? 'read' : 'save'} a file. ${await res.text()}`);
    return new Uint8Array(await res.arrayBuffer());
  }
  const library = createLibrary({
    canTrash: false,
    async readIndex() {
      const data = await file('GET', 'library.json');
      return data && JSON.parse(new TextDecoder().decode(data));
    },
    writeIndex: (data) => file('PUT', 'library.json', new TextEncoder().encode(JSON.stringify(data, null, 2))),
    read: (folder, name) => file('GET', `${folder}/${name}`),
    write: (folder, name, bytes) => file('PUT', `${folder}/${name}`, bytes),
    async discard(files) { for (const [folder, name] of files) await file('DELETE', `${folder}/${name}`); },
  });

  window.backend = {
    // The same calls the page makes to the server
    call(method, path, body) {
      const url = new URL(path, 'http://phone/'), [, kind, id] = url.pathname.split('/');
      const bytes = async () => new Uint8Array(await body.arrayBuffer()); // sent as bytes: a web view drops Blob bodies
      return library.run(method, kind, id, url.searchParams, {
        json: async () => JSON.parse(JSON.stringify(body)),
        bytes,
        save: async (folder, name) => file('PUT', `${folder}/${name}`, await bytes()),
      });
    },
    async audio(kind, id) {
      const data = await file('GET', (await library.locate(kind, id)).join('/'));
      if (!data) throw fail(404, 'The audio file is missing');
      return data.buffer;
    },
  };
})();
