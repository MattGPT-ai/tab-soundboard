// Runs in the soundboard page: passes its recording state on to the extension's icon.
document.documentElement.dataset.extension = 'installed';
const send = (state) => chrome.runtime.sendMessage(state).catch(() => {});
addEventListener('message', (e) => { if (e.source === window && e.data?.tabRecorder) send(e.data.tabRecorder); });
addEventListener('pagehide', () => send('idle'));
