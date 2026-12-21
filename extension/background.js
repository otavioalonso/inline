// Sends arxiv.org PDF links to the Inline viewer, and opens the viewer from
// the toolbar button. A PDF link with a query (?inline=0, which the viewer's
// own "PDF" link adds) is left alone.
const VIEWER = chrome.runtime.getURL("index.html");
const ID = String.raw`[0-9]{4}\.[0-9]{4,5}(?:v[0-9]+)?|[a-z-]+(?:\.[A-Z]{2})?/[0-9]{7}(?:v[0-9]+)?`;

async function installRedirect() {
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [1],
    addRules: [
      {
        id: 1,
        priority: 1,
        action: { type: "redirect", redirect: { regexSubstitution: `${VIEWER}?arxiv=\\1` } },
        condition: {
          regexFilter: `^https?://(?:www\\.)?arxiv\\.org/pdf/(${ID})(?:\\.pdf)?$`,
          resourceTypes: ["main_frame"],
        },
      },
    ],
  });
}

chrome.runtime.onInstalled.addListener(installRedirect);
chrome.runtime.onStartup.addListener(installRedirect);
chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: VIEWER }));
