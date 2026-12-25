// Click the icon to record the tab you are on; click it again, from any tab, to stop.
// The soundboard page does the recording. This only hands it the tab's audio.
const BOARD = 'http://localhost:4444/';
const BOARD_TABS = ['http://localhost:4444/*', 'http://127.0.0.1:4444/*'];

// The icon shows what a click will do: a round record button, or a square stop button.
const STATES = {
  recording: { icon: 'stop', text: '', color: '#666666', title: 'Stop recording' },
  saved: { icon: 'icon', text: '✓', color: '#1f7a3d', title: 'Saved. Click to record this tab' },
  idle: { icon: 'icon', text: '', color: '#666666', title: 'Record this tab' },
};
function show({ icon, text, color, title }) {
  if (icon) chrome.action.setIcon({ path: { 32: `/${icon}32.png`, 128: `/${icon}128.png` } });
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setTitle({ title });
}
// Leaves the icon alone, since a problem doesn't start or stop anything.
const showProblem = (title) => show({ text: '!', color: '#b35900', title });

async function inBoard(tabId, func, args = []) {
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args });
  return result;
}
async function findBoard() {
  const [open] = await chrome.tabs.query({ url: BOARD_TABS });
  if (open) return open;
  const tab = await chrome.tabs.create({ url: BOARD, active: false });
  for (let i = 0; i < 50 && (await chrome.tabs.get(tab.id)).status !== 'complete'; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return tab;
}

chrome.action.onClicked.addListener(async (tab) => {
  try {
    const board = await findBoard();
    const state = await inBoard(board.id, () => window.tabRecorder?.state());
    if (!state) return showProblem('Update and start the soundboard (node server.js), then reload its tab');
    if (state === 'recording') return await inBoard(board.id, () => window.tabRecorder.stop());
    if (state === 'unsaved') return showProblem('The last recording was not saved. Open the soundboard first');
    if (tab.id === board.id) return showProblem('Go to the tab you want to record, then click');
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id, consumerTabId: board.id });
    const problem = await inBoard(board.id, (id, title) => window.tabRecorder.start(id, title), [streamId, tab.title]);
    if (problem) showProblem(problem);
  } catch (err) {
    console.error(err);
    showProblem(/error page|Cannot access contents/.test(err.message)
      ? 'Start the soundboard first: node server.js'
      : `Couldn't record this tab: ${err.message}`);
  }
});

// The page reports when recording starts and ends, however that happens.
chrome.runtime.onMessage.addListener((state) => { if (Object.hasOwn(STATES, state)) show(STATES[state]); });
