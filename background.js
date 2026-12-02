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

// Modelos que não servem no endpoint de chat (multi-agente, imagem, voz…)
const NOT_CHAT_RE = /multi[-_ ]?agent|agent|heavy|research|code|image|vision|imagine|embed|video|tts|voice|realtime|audio/i;

async function pickModel(apiKey, bad = []) {
  const r = await fetch(XAI + "/models", { headers: { Authorization: "Bearer " + apiKey } });
  if (!r.ok) throw new Error(await apiError(r));
  const j = await r.json();
  const ids = (j.data || [])
    .map((m) => m.id)
    .filter((id) => /grok/i.test(id) && !NOT_CHAT_RE.test(id) && !bad.includes(id));
  if (!ids.length) throw new Error("Nenhum modelo Grok de chat disponível nesta chave. Digite um modelo no campo Modelo.");
  // prefere rápido e sem "raciocínio" (responde mais rápido e mais barato)
  const score = (id) =>
    (/non-reason/i.test(id) ? 0 : /reason/i.test(id) ? 2 : 1) + (/fast|mini/i.test(id) ? 0 : 1);
  const ver = (id) => (id.match(/\d+/g) || []).map(Number); // grok-4.20 > grok-4.7
  const cmpVer = (a, b) => {
    const va = ver(a);
    const vb = ver(b);
    for (let i = 0; i < Math.max(va.length, vb.length); i++) {
      const d = (vb[i] || 0) - (va[i] || 0);
      if (d) return d;
    }
    return 0;
  };
  ids.sort((a, b) => score(a) - score(b) || cmpVer(a, b));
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

async function loadSettings() {
  const { autoReply: s0 } = await chrome.storage.local.get({ autoReply: AUTOREPLY_DEFAULTS });
  return { ...AUTOREPLY_DEFAULTS, ...(s0 || {}) };
}

// Erro de "modelo não serve para chat" → o modelo automático é trocado por outro
const WRONG_MODEL_RE = /multi.?agent|not allowed on chat completions|not supported|does not exist|not found|invalid model|model/i;

async function askGrok(question) {
  try {
    return await askGrokOnce(question);
  } catch (e) {
    const s = await loadSettings();
    const msg = String(e && e.message ? e.message : e);
    if (!(s.model || "").trim() && e.badModel && WRONG_MODEL_RE.test(msg)) {
      const bad = [...new Set([...(s.badModels || []), e.badModel])];
      await chrome.storage.local.set({ autoReply: { ...s, resolvedModel: "", badModels: bad } });
      return await askGrokOnce(question); // tenta com outro modelo
    }
    throw e;
  }
}

async function askGrokOnce(question) {
  const s = await loadSettings();
  const apiKey = (s.apiKey || "").trim();
  if (!apiKey) throw new Error("Coloque a API KEY do Grok na AUTO-RESPOSTA.");
  let model = (s.model || "").trim() || s.resolvedModel;
  if (model && !(s.model || "").trim() && NOT_CHAT_RE.test(model)) model = ""; // escolha antiga ruim
  if (!model) {
    model = await pickModel(apiKey, s.badModels || []);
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
    const err = new Error(await apiError(r));
    if (r.status === 400 || r.status === 404) err.badModel = model;
    if ((s.model || "").trim() && WRONG_MODEL_RE.test(err.message)) {
      err.message += ` — o modelo "${model}" não serve para isso; apague o campo Modelo para a extensão escolher sozinha.`;
    }
    throw err;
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
