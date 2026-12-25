// Click the icon to record the tab you are on; click it again, from any tab, to stop.
// The soundboard page does the recording. This only hands it the tab's audio.
const BOARD = 'http://localhost:4444/';
const BOARD_TABS = ['http://localhost:4444/*', 'http://127.0.0.1:4444/*'];

const STATES = {
  recording: { text: 'REC', color: '#c62a2f', title: 'Stop recording' },
  saved: { text: '✓', color: '#1f7a3d', title: 'Saved. Click to record this tab' },
  idle: { text: '', color: '#666666', title: 'Record this tab' },
};
function show({ text, color, title }) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setTitle({ title });
}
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
