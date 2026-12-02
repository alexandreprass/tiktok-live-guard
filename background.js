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

// ---------- AUTO-RESPOSTA: chamada ao Grok (xAI) ----------
// Feita aqui no background (não na página do TikTok) para a chave da API
// nunca passar pela página.
const XAI = "https://api.x.ai/v1";
const AUTOREPLY_DEFAULTS = { description: "", apiKey: "", model: "", resolvedModel: "", maxChars: 100 };

function buildPrompt(question, description, maxChars) {
  return (
    `formule uma resposta para a seguinte pergunta: ${question}\n` +
    `DESCRIÇÃO DO PRODUTO: ${description || "(sem descrição)"}\n` +
    `Observações:\n` +
    `-Respostas curtas de 1 ou 2 linhas\n` +
    `-Só responda sobre o produto, se for outro comentario engraçado, responda sobre de forma ironica.\n` +
    `-Na resposta a esse pedido, só envie a resposta sem nenhum texto adicional, só me envie de volta o que vai ser respondido ao cliente.\n` +
    `-Ofensas não responda, só diga OFENSA na resposta.\n` +
    `-No máximo ${Math.max(30, Math.floor((maxChars || 100) * 0.55))} caracteres (o chat da LIVE é curto).`
  );
}

async function pickModel(apiKey) {
  const r = await fetch(XAI + "/models", { headers: { Authorization: "Bearer " + apiKey } });
  if (!r.ok) throw new Error(await apiError(r));
  const j = await r.json();
  const ids = (j.data || []).map((m) => m.id).filter((id) => /grok/i.test(id) && !/image|vision|imagine|embed|video|tts|voice/i.test(id));
  if (!ids.length) throw new Error("Nenhum modelo Grok disponível nesta chave.");
  const score = (id) => (/fast|mini/i.test(id) ? 0 : 1) + (/reason/i.test(id) && !/non-reason/i.test(id) ? 1 : 0);
  ids.sort((a, b) => score(a) - score(b) || b.localeCompare(a, undefined, { numeric: true }));
  return ids[0];
}

async function apiError(r) {
  let msg = "";
  try {
    const j = await r.json();
    msg = (j.error && (j.error.message || j.error)) || j.message || JSON.stringify(j);
  } catch {
    msg = await r.text().catch(() => "");
  }
  if (r.status === 401 || r.status === 403) return "Chave da API do Grok inválida ou sem permissão (" + r.status + ").";
  if (r.status === 429) return "Limite/créditos da API do Grok esgotados (429).";
  return `Erro da API do Grok (${r.status}): ${String(msg).slice(0, 200)}`;
}

async function askGrok(question) {
  const { autoReply: s0 } = await chrome.storage.local.get({ autoReply: AUTOREPLY_DEFAULTS });
  const s = { ...AUTOREPLY_DEFAULTS, ...(s0 || {}) };
  const apiKey = (s.apiKey || "").trim();
  if (!apiKey) throw new Error("Coloque a API KEY do Grok na AUTO-RESPOSTA.");
  let model = (s.model || "").trim() || s.resolvedModel;
  if (!model) {
    model = await pickModel(apiKey);
    await chrome.storage.local.set({ autoReply: { ...s, resolvedModel: model } });
  }
  const r = await fetch(XAI + "/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: buildPrompt(question, s.description, s.maxChars) }],
      temperature: 0.7,
      max_tokens: 400,
    }),
  });
  if (!r.ok) {
    // modelo escolhido sumiu da conta: escolhe outro na próxima
    if (r.status === 404 && !s.model) await chrome.storage.local.set({ autoReply: { ...s, resolvedModel: "" } });
    throw new Error(await apiError(r));
  }
  const j = await r.json();
  let text = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || "";
  text = String(text)
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim()
    .replace(/^["“”']+|["“”']+$/g, "")
    .trim();
  return { text, model };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || (msg.type !== "TLG_GROK" && msg.type !== "TLG_GROK_TEST")) return;
  const t0 = Date.now();
  askGrok(String(msg.question || "").slice(0, 300))
    .then((r) => sendResponse({ ok: true, ...r, ms: Date.now() - t0 }))
    .catch((e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }));
  return true;
});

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
