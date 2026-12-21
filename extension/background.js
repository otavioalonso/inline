// Sends arxiv.org PDF links to the Inline viewer, and opens the viewer from
// the toolbar button. A PDF link with a query (?inline=0, which the viewer's
// own "PDF" link adds) is left alone.
//
// Runs as Chrome's service worker and as Firefox's background script (the
// manifest declares both; each browser uses its own). Firefox's promise-based
// API is `browser`; Chrome's `chrome` returns promises in Manifest V3 too.
const ext = globalThis.browser ?? globalThis.chrome;
const VIEWER = ext.runtime.getURL("index.html");
const ID = String.raw`[0-9]{4}\.[0-9]{4,5}(?:v[0-9]+)?|[a-z-]+(?:\.[A-Z]{2})?/[0-9]{7}(?:v[0-9]+)?`;

async function installRedirect() {
  await ext.declarativeNetRequest.updateDynamicRules({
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

ext.runtime.onInstalled.addListener(installRedirect);
ext.runtime.onStartup.addListener(installRedirect);
ext.action.onClicked.addListener(() => ext.tabs.create({ url: VIEWER }));
