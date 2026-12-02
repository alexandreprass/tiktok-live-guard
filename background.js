// Abre o painel lateral ao clicar no ícone (fica aberto na lateral do Chrome)
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((err) => console.warn("[Live Guard] sidePanel behavior:", err));
  injectIntoOpenTabs();
});

chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => {});
});

// Garante o comportamento também ao carregar o service worker
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => {});

// Ao instalar/atualizar (⟳ em chrome://extensions) o Chrome NÃO coloca a versão
// nova nas abas já abertas — só depois de F5, e F5 derruba a LIVE. Então a
// extensão se injeta sozinha nas abas do TikTok Shop abertas.
// - content.js: a cópia antiga desta extensão na aba para sozinha.
// - video-cam.js (câmera virtual): só é injetado se a aba ainda não tiver um,
//   para não mexer no vídeo de uma LIVE que já está no ar.
async function injectIntoOpenTabs() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: ["https://shop.tiktok.com/*"] });
  } catch (e) {
    console.warn("[Live Guard] tabs.query", e);
    return;
  }
  for (const tab of tabs) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", files: ["video-cam.js"] });
      console.info("[Live Guard] reinjetado na aba", tab.id);
    } catch (e) {
      console.warn("[Live Guard] não deu para injetar na aba", tab.id, e);
    }
  }
}
