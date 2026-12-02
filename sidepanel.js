const toggleBtn = document.getElementById("toggle");
const hudToggleBtn = document.getElementById("hudToggle");
const statusEl = document.getElementById("status");
const delayInput = document.getElementById("delay");
const detectDelayInput = document.getElementById("detectDelay");
const saveBtn = document.getElementById("save");

const countdownEl = document.getElementById("countdown");
const timerMetaEl = document.getElementById("timerMeta");
const timerStateEl = document.getElementById("timerState");
const hoursEl = document.getElementById("hours");
const timerStartBtn = document.getElementById("timerStart");
const timerStopBtn = document.getElementById("timerStop");

const SYNC_DEFAULTS = {
  enabled: false,
  clickDelayMs: 2000,
  detectDelayMs: 1500,
  hudEnabled: true,
  lastEvent: "",
};

const LOCAL_DEFAULTS = {
  timerHours: 8,
  timerEndAt: 0,
  timerRunning: false,
  timerFinished: false,
};

let selectedHours = 8;
let tickInterval = null;

function applyToggleUI(btn, enabled) {
  btn.classList.toggle("on", enabled);
  btn.classList.toggle("off", !enabled);
  btn.setAttribute("aria-pressed", String(enabled));
  btn.querySelector(".toggle-text").textContent = enabled
    ? "LIGADO"
    : "DESLIGADO";
}

function setStatus(text) {
  statusEl.textContent = text || "—";
}

function formatMs(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}

function selectHourUI(hours) {
  selectedHours = hours;
  hoursEl.querySelectorAll(".hour-btn").forEach((btn) => {
    btn.classList.toggle("selected", Number(btn.dataset.h) === hours);
  });
}

function setHoursEnabled(enabled) {
  hoursEl.querySelectorAll(".hour-btn").forEach((btn) => {
    btn.disabled = !enabled;
  });
}

function paintCountdown(remainingMs, { running, finished }) {
  countdownEl.textContent = formatMs(remainingMs);
  countdownEl.classList.toggle("running", running && remainingMs > 0);
  countdownEl.classList.toggle("urgent", running && remainingMs > 0 && remainingMs <= 5 * 60 * 1000);
  countdownEl.classList.toggle("done", finished || (running && remainingMs <= 0));

  if (running && remainingMs > 0) {
    timerStateEl.textContent = "rodando";
    timerStateEl.className = "badge run";
    timerStartBtn.disabled = true;
    timerStopBtn.disabled = false;
    setHoursEnabled(false);
  } else if (finished || (running && remainingMs <= 0)) {
    timerStateEl.textContent = "limite";
    timerStateEl.className = "badge done";
    timerStartBtn.disabled = false;
    timerStopBtn.disabled = true;
    setHoursEnabled(true);
  } else {
    timerStateEl.textContent = "parado";
    timerStateEl.className = "badge";
    timerStartBtn.disabled = false;
    timerStopBtn.disabled = true;
    setHoursEnabled(true);
  }
}

function stopTick() {
  if (tickInterval) {
    clearInterval(tickInterval);
    tickInterval = null;
  }
}

async function refreshTimerFromStorage() {
  const data = await chrome.storage.local.get(LOCAL_DEFAULTS);
  selectHourUI(Number(data.timerHours) || 8);

  const endAt = Number(data.timerEndAt) || 0;
  const running = Boolean(data.timerRunning);
  const finished = Boolean(data.timerFinished);

  if (running && endAt > 0) {
    const remaining = endAt - Date.now();
    if (remaining <= 0) {
      paintCountdown(0, { running: false, finished: true });
      timerMetaEl.textContent = `Limite de ${data.timerHours}h atingido — encerrando LIVE…`;
    } else {
      paintCountdown(remaining, { running: true, finished: false });
      const ends = new Date(endAt).toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
      });
      timerMetaEl.textContent = `Limite ${data.timerHours}h · encerra ~${ends}`;
    }
  } else if (finished) {
    paintCountdown(0, { running: false, finished: true });
    timerMetaEl.textContent = `Timer de ${data.timerHours}h finalizado`;
  } else {
    paintCountdown((Number(data.timerHours) || selectedHours) * 3600 * 1000, {
      running: false,
      finished: false,
    });
    timerMetaEl.textContent = "Escolha o limite e aperte Start";
  }
}

function startLocalTick() {
  stopTick();
  tickInterval = setInterval(async () => {
    const data = await chrome.storage.local.get(LOCAL_DEFAULTS);
    if (!data.timerRunning || !data.timerEndAt) {
      await refreshTimerFromStorage();
      return;
    }
    const remaining = data.timerEndAt - Date.now();
    if (remaining <= 0) {
      paintCountdown(0, { running: false, finished: true });
      timerMetaEl.textContent = `Limite de ${data.timerHours}h atingido`;
      return;
    }
    paintCountdown(remaining, { running: true, finished: false });
    const ends = new Date(data.timerEndAt).toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit",
    });
    timerMetaEl.textContent = `Limite ${data.timerHours}h · encerra ~${ends}`;
  }, 250);
}

hoursEl.addEventListener("click", async (e) => {
  const btn = e.target.closest(".hour-btn");
  if (!btn || btn.disabled) return;
  const h = Number(btn.dataset.h);
  selectHourUI(h);
  await chrome.storage.local.set({ timerHours: h });
  const data = await chrome.storage.local.get(LOCAL_DEFAULTS);
  if (!data.timerRunning) {
    paintCountdown(h * 3600 * 1000, { running: false, finished: false });
    timerMetaEl.textContent = `Selecionado: ${h} hora${h > 1 ? "s" : ""}`;
  }
});

timerStartBtn.addEventListener("click", () => startTimer());

async function startTimer() {
  const hours = selectedHours;
  const endAt = Date.now() + hours * 3600 * 1000;
  await chrome.storage.local.set({
    timerHours: hours,
    timerEndAt: endAt,
    timerRunning: true,
    timerFinished: false,
  });
  await chrome.storage.sync.set({
    lastEvent: `${new Date().toLocaleTimeString("pt-BR")} — Timer ${hours}h iniciado`,
  });
  setStatus(`Timer de ${hours}h em andamento.`);
  await refreshTimerFromStorage();
  startLocalTick();
}

timerStopBtn.addEventListener("click", async () => {
  const data = await chrome.storage.local.get(LOCAL_DEFAULTS);
  await chrome.storage.local.set({
    timerRunning: false,
    timerEndAt: 0,
    timerFinished: false,
    timerHours: data.timerHours || selectedHours,
  });
  await chrome.storage.sync.set({
    lastEvent: `${new Date().toLocaleTimeString("pt-BR")} — Timer parado`,
  });
  setStatus("Timer parado.");
  stopTick();
  await refreshTimerFromStorage();
});

// ================= ABAS =================
const tabButtons = document.querySelectorAll(".tab");
function showTab(name) {
  tabButtons.forEach((b) => {
    const on = b.dataset.tab === name;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  });
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === "tab-" + name));
  chrome.storage.local.set({ panelTab: name }).catch(() => {});
}
tabButtons.forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

// ================= LIVE COM VÍDEO =================
const videoFileInput = document.getElementById("videoFile");
const videoSavedEl = document.getElementById("videoSaved");
const videoBadgeEl = document.getElementById("videoBadge");
const liveTitleInput = document.getElementById("liveTitle");
const practiceInput = document.getElementById("practiceMode");
const startTimerTooInput = document.getElementById("startTimerToo");
const startLiveBtn = document.getElementById("startLive");
const videoStatusEl = document.getElementById("videoStatus");

const CHUNK_BYTES = 16 * 1024 * 1024;

function setVideoStatus(text, isError) {
  videoStatusEl.textContent = text;
  videoStatusEl.classList.toggle("err", !!isError);
}

// O vídeo fica salvo no IndexedDB da extensão para não precisar escolher de novo
function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("tlg-video", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbPut(key, value) {
  const db = await idb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction("files", "readwrite");
    tx.objectStore("files").put(value, key);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
async function idbGet(key) {
  const db = await idb();
  const value = await new Promise((resolve, reject) => {
    const req = db.transaction("files").objectStore("files").get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return value;
}

function formatSize(bytes) {
  return bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + " MB" : Math.round(bytes / 1024) + " KB";
}

async function showSavedVideo() {
  let saved = null;
  try {
    saved = await idbGet("current");
  } catch {
    /* ignore */
  }
  if (saved && saved.file) {
    videoSavedEl.textContent = `Salvo: ${saved.file.name} (${formatSize(saved.file.size)})`;
    videoBadgeEl.textContent = "vídeo pronto";
    videoBadgeEl.className = "badge ok";
  } else {
    videoSavedEl.textContent = "Nenhum vídeo salvo.";
    videoBadgeEl.textContent = "sem vídeo";
    videoBadgeEl.className = "badge";
  }
  return saved;
}

// Testa se o Chrome consegue copiar a imagem do vídeo (HEVC do iPhone sai preto)
function probeVideo(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.src = url;
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      v.pause();
      v.removeAttribute("src");
      v.load();
      URL.revokeObjectURL(url);
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: true, unknown: true }), 12000);
    v.onerror = () => {
      clearTimeout(timer);
      finish({ ok: false, reason: "unsupported" });
    };
    v.onloadeddata = async () => {
      if (!v.videoWidth || !v.videoHeight) {
        // HEVC sem suporte: o Chrome toca só o áudio, sem imagem
        clearTimeout(timer);
        return finish({ ok: false, reason: "no-image" });
      }
      try {
        await v.play();
      } catch {
        /* sem play: testa o quadro parado mesmo */
      }
      const t0 = v.currentTime;
      const c = document.createElement("canvas");
      c.width = 54;
      c.height = 96;
      const x = c.getContext("2d");
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 400));
        x.drawImage(v, 0, 0, 54, 96);
        const d = x.getImageData(0, 0, 54, 96).data;
        for (let k = 0; k < d.length; k += 4) {
          if (d[k] || d[k + 1] || d[k + 2]) {
            clearTimeout(timer);
            return finish({ ok: true, size: [v.videoWidth, v.videoHeight] });
          }
        }
      }
      clearTimeout(timer);
      finish(v.currentTime !== t0 ? { ok: false, reason: "black" } : { ok: true, unknown: true });
    };
  });
}

videoFileInput.addEventListener("change", async () => {
  const file = videoFileInput.files && videoFileInput.files[0];
  if (!file) return;
  try {
    await idbPut("current", { file, id: `${file.name}|${file.size}|${file.lastModified}` });
    await showSavedVideo();
    setVideoStatus("Vídeo salvo. Testando se a imagem funciona na LIVE…");
    const p = await probeVideo(file);
    await panelLog("video:probe", { name: file.name, mb: Math.round(file.size / 1048576), ...p });
    if (!p.ok) {
      setVideoStatus(
        p.reason === "unsupported"
          ? "⚠ O Chrome não abre este vídeo. Converta para MP4 H.264."
          : p.reason === "no-image"
            ? "⚠ O Chrome só consegue o SOM deste vídeo, sem imagem (vídeo HEVC/H.265, padrão do iPhone) — a LIVE ficaria preta. Converta para MP4 H.264."
            : "⚠ A imagem deste vídeo sai PRETA no Chrome (geralmente HEVC/H.265, padrão do iPhone). Converta para MP4 H.264 antes de usar.",
        true
      );
    } else {
      const vertical = p.size && p.size[1] > p.size[0];
      setVideoStatus(
        "✅ Vídeo salvo e testado." +
          (p.size && !vertical ? " Obs.: é horizontal — vai aparecer com faixas pretas (a LIVE é vertical)." : "") +
          " Aperte COMEÇAR quando quiser."
      );
    }
  } catch (e) {
    setVideoStatus("Não consegui salvar o vídeo: " + (e && e.message ? e.message : e), true);
  }
  videoFileInput.value = "";
});

liveTitleInput.addEventListener("input", () => chrome.storage.local.set({ liveTitle: liveTitleInput.value }));
practiceInput.addEventListener("change", () => chrome.storage.local.set({ livePractice: practiceInput.checked }));
startTimerTooInput.addEventListener("change", () => chrome.storage.local.set({ liveStartTimer: startTimerTooInput.checked }));

async function getLiveTab() {
  const tabs = await chrome.tabs.query({ url: ["https://shop.tiktok.com/*"] });
  if (!tabs.length) return null;
  return (
    tabs.find((t) => t.active && /\/streamer\//.test(t.url || "")) ||
    tabs.find((t) => /\/streamer\/live/.test(t.url || "")) ||
    tabs.find((t) => t.active) ||
    tabs[0]
  );
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

// ================= ÁUDIO =================
const videoSoundToggle = document.getElementById("videoSoundToggle");
const videoVolumeInput = document.getElementById("videoVolume");
const videoVolumeLabel = document.getElementById("videoVolumeLabel");
const secSourceSelect = document.getElementById("secSource");
const secVolumeInput = document.getElementById("secVolume");
const secVolumeLabel = document.getElementById("secVolumeLabel");
const refreshAudioBtn = document.getElementById("refreshAudio");
const audioStatusEl = document.getElementById("audioStatus");
const SYSTEM_AUDIO_ID = "__system__";
const SYS_CLICK_MSG =
  "👉 Na aba do TikTok, clique no botão rosa 🎵 (canto inferior esquerdo), escolha “Tela inteira” e marque “Compartilhar áudio do sistema”.";
const AUDIO_DEFAULTS = { videoMuted: false, videoVolume: 1, secDeviceId: "", secLabel: "", secVolume: 1 };
let audioSettings = { ...AUDIO_DEFAULTS };
const AUDIO_HINT = audioStatusEl.innerHTML;

function paintAudio() {
  applyToggleUI(videoSoundToggle, !audioSettings.videoMuted);
  videoVolumeInput.value = Math.round(audioSettings.videoVolume * 100);
  videoVolumeLabel.textContent = videoVolumeInput.value + "%";
  secVolumeInput.value = Math.round(audioSettings.secVolume * 100);
  secVolumeLabel.textContent = secVolumeInput.value + "%";
  if (audioSettings.secDeviceId && ![...secSourceSelect.options].some((o) => o.value === audioSettings.secDeviceId)) {
    secSourceSelect.add(new Option(audioSettings.secLabel || "Fonte salva", audioSettings.secDeviceId));
  }
  secSourceSelect.value = audioSettings.secDeviceId || "";
}

function audioForPage() {
  const { videoMuted, videoVolume, secDeviceId, secVolume } = audioSettings;
  return { videoMuted, videoVolume, secDeviceId, secVolume };
}

let audioPushTimer = null;
async function saveAndPushAudio() {
  await chrome.storage.local.set({ liveAudio: audioSettings });
  clearTimeout(audioPushTimer);
  audioPushTimer = setTimeout(async () => {
    const tab = await getLiveTab().catch(() => null);
    if (!tab) return;
    try {
      const r = await chrome.tabs.sendMessage(tab.id, { type: "TLG_SET_AUDIO", audio: audioForPage() });
      if (r && r.secError) audioStatusEl.textContent = r.secError;
      else if (r && r.armed) audioStatusEl.textContent = "✅ Áudio atualizado na LIVE.";
      else audioStatusEl.innerHTML = AUDIO_HINT;
    } catch {
      /* aba sem a extensão ainda: vale no próximo COMEÇAR */
    }
  }, 150);
}

videoSoundToggle.addEventListener("click", () => {
  audioSettings.videoMuted = !audioSettings.videoMuted;
  paintAudio();
  saveAndPushAudio();
});
videoVolumeInput.addEventListener("input", () => {
  audioSettings.videoVolume = Number(videoVolumeInput.value) / 100;
  videoVolumeLabel.textContent = videoVolumeInput.value + "%";
  saveAndPushAudio();
});
secVolumeInput.addEventListener("input", () => {
  audioSettings.secVolume = Number(secVolumeInput.value) / 100;
  secVolumeLabel.textContent = secVolumeInput.value + "%";
  saveAndPushAudio();
});
secSourceSelect.addEventListener("change", () => {
  audioSettings.secDeviceId = secSourceSelect.value;
  audioSettings.secLabel = secSourceSelect.selectedOptions[0] ? secSourceSelect.selectedOptions[0].text : "";
  saveAndPushAudio();
});

async function refreshAudioDevices() {
  const tab = await getLiveTab().catch(() => null);
  if (!tab) {
    audioStatusEl.textContent = "Abra o Console de LIVE para listar as fontes de áudio.";
    return;
  }
  audioStatusEl.textContent = "Buscando fontes de áudio…";
  let r = null;
  try {
    r = await chrome.tabs.sendMessage(tab.id, { type: "TLG_LIST_AUDIO" });
  } catch {
    r = null;
  }
  if (!r || !r.ok || !Array.isArray(r.devices)) {
    audioStatusEl.textContent = "A aba do TikTok não respondeu. Dê F5 nela e clique em ⟳.";
    return;
  }
  const keep = audioSettings.secDeviceId;
  secSourceSelect.innerHTML = "";
  secSourceSelect.add(new Option("Nenhuma", ""));
  secSourceSelect.add(new Option("🖥 Som do PC (tudo que toca no computador)", SYSTEM_AUDIO_ID));
  r.devices.forEach((d) => secSourceSelect.add(new Option(d.label, d.id)));
  if (keep && keep !== SYSTEM_AUDIO_ID && !r.devices.some((d) => d.id === keep)) {
    secSourceSelect.add(new Option((audioSettings.secLabel || "Fonte salva") + " (não encontrada)", keep));
  }
  secSourceSelect.value = keep || "";
  audioStatusEl.innerHTML = r.devices.length ? AUDIO_HINT : "Nenhuma entrada de áudio encontrada.";
}
refreshAudioBtn.addEventListener("click", refreshAudioDevices);

// ================= FIXAR PRODUTO =================
const autoPinToggle = document.getElementById("autoPinToggle");
const pinProductInput = document.getElementById("pinProduct");
const pinIntervalInput = document.getElementById("pinInterval");
const pinMethodSelect = document.getElementById("pinMethod");
const AUTOPIN_DEFAULTS = { enabled: false, productIndex: 1, intervalSec: 60, method: "repin" };
let autoPinSettings = { ...AUTOPIN_DEFAULTS };

function paintAutoPin() {
  applyToggleUI(autoPinToggle, !!autoPinSettings.enabled);
  pinProductInput.value = autoPinSettings.productIndex;
  pinIntervalInput.value = autoPinSettings.intervalSec;
  pinMethodSelect.value = autoPinSettings.method;
}
async function saveAutoPin() {
  autoPinSettings.productIndex = Math.min(50, Math.max(1, Math.round(Number(pinProductInput.value) || 1)));
  autoPinSettings.intervalSec = Math.min(600, Math.max(15, Math.round(Number(pinIntervalInput.value) || 60)));
  autoPinSettings.method = pinMethodSelect.value === "extend" ? "extend" : "repin";
  paintAutoPin();
  await chrome.storage.local.set({ autoPin: autoPinSettings });
  await panelLog("autopin:saved", autoPinSettings);
}
autoPinToggle.addEventListener("click", () => {
  autoPinSettings.enabled = !autoPinSettings.enabled;
  saveAutoPin();
});
pinProductInput.addEventListener("change", saveAutoPin);
pinIntervalInput.addEventListener("change", saveAutoPin);
pinMethodSelect.addEventListener("change", saveAutoPin);
chrome.storage.local.get({ autoPin: AUTOPIN_DEFAULTS }).then((d) => {
  autoPinSettings = { ...AUTOPIN_DEFAULTS, ...(d.autoPin || {}) };
  paintAutoPin();
});

// ================= AUTO-RESPOSTA =================
const arToggle = document.getElementById("arToggle");
const arDescription = document.getElementById("arDescription");
const arApiKey = document.getElementById("arApiKey");
const arMode = document.getElementById("arMode");
const arGap = document.getElementById("arGap");
const arModel = document.getElementById("arModel");
const arMaxChars = document.getElementById("arMaxChars");
const arTestQ = document.getElementById("arTestQ");
const arTestBtn = document.getElementById("arTest");
const arStatus = document.getElementById("arStatus");
const AR_DEFAULTS = { enabled: false, description: "", apiKey: "", mode: "questions", minGapSec: 8, model: "", resolvedModel: "", maxChars: 100 };
let arSettings = { ...AR_DEFAULTS };

function paintAutoReply() {
  applyToggleUI(arToggle, !!arSettings.enabled);
  arDescription.value = arSettings.description;
  arApiKey.value = arSettings.apiKey;
  arMode.value = arSettings.mode;
  arGap.value = arSettings.minGapSec;
  arModel.value = arSettings.model;
  arModel.placeholder = arSettings.resolvedModel ? "automático: " + arSettings.resolvedModel : "automático";
  arMaxChars.value = arSettings.maxChars;
}
async function saveAutoReply() {
  const cur = (await chrome.storage.local.get({ autoReply: AR_DEFAULTS })).autoReply || {};
  arSettings = {
    ...AR_DEFAULTS,
    ...cur,
    enabled: arSettings.enabled,
    description: arDescription.value.trim(),
    apiKey: arApiKey.value.trim(),
    mode: arMode.value === "all" ? "all" : "questions",
    minGapSec: Math.min(120, Math.max(3, Math.round(Number(arGap.value) || 8))),
    model: arModel.value.trim(),
    maxChars: Math.min(300, Math.max(60, Math.round(Number(arMaxChars.value) || 100))),
  };
  if (arSettings.model !== (cur.model || "")) arSettings.resolvedModel = "";
  await chrome.storage.local.set({ autoReply: arSettings });
  paintAutoReply();
  const { apiKey, ...safe } = arSettings;
  await panelLog("autoreply:saved", { ...safe, hasKey: !!apiKey, description: safe.description.length + " letras" });
}
arToggle.addEventListener("click", async () => {
  if (!arSettings.enabled && (!arApiKey.value.trim() || !arDescription.value.trim())) {
    arStatus.textContent = "⚠ Preencha a descrição do produto e a API KEY do Grok antes de ativar.";
    return;
  }
  arSettings.enabled = !arSettings.enabled;
  await saveAutoReply();
  arStatus.textContent = arSettings.enabled
    ? "✅ AUTO-RESPOSTA ligada: responde as perguntas novas do chat enquanto a LIVE estiver no ar."
    : "AUTO-RESPOSTA desligada.";
});
[arDescription, arApiKey, arMode, arGap, arModel, arMaxChars].forEach((el) => el.addEventListener("change", saveAutoReply));
arTestBtn.addEventListener("click", async () => {
  await saveAutoReply();
  const q = arTestQ.value.trim() || "quanto custa?";
  arStatus.textContent = "Perguntando ao Grok…";
  arTestBtn.disabled = true;
  try {
    const r = await chrome.runtime.sendMessage({ type: "TLG_GROK_TEST", question: q });
    if (!r || !r.ok) {
      arStatus.textContent = "⚠ " + ((r && r.error) || "sem resposta do background");
    } else {
      const ans = String(r.text || "");
      const offense = /^ofensa\b/i.test(ans.replace(/[^\p{L}\s]/gu, "").trim());
      arStatus.textContent = offense
        ? `Grok respondeu OFENSA → essa mensagem seria ignorada. (${r.model}, ${(r.ms / 1000).toFixed(1)} s)`
        : `No chat ficaria: @cliente "${q}" ${ans}  — (${r.model}, ${(r.ms / 1000).toFixed(1)} s)`;
      const cur = (await chrome.storage.local.get({ autoReply: AR_DEFAULTS })).autoReply || {};
      arSettings = { ...AR_DEFAULTS, ...cur };
      paintAutoReply();
    }
  } catch (e) {
    arStatus.textContent = "⚠ " + (e && e.message ? e.message : e);
  } finally {
    arTestBtn.disabled = false;
  }
});
chrome.storage.local.get({ autoReply: AR_DEFAULTS }).then((d) => {
  arSettings = { ...AR_DEFAULTS, ...(d.autoReply || {}) };
  paintAutoReply();
});

// ---- medidores de sinal (atualizam enquanto o painel está aberto) ----
const videoMeterEl = document.getElementById("videoMeter");
const secMeterEl = document.getElementById("secMeter");
const secSignalEl = document.getElementById("secSignal");
let silentSince = 0;
let meterTabId = null;
const pct = (v) => (v == null ? 0 : Math.min(100, Math.round(Math.sqrt(v) * 100)));

async function pollLevels() {
  if (document.hidden || !document.getElementById("tab-live").classList.contains("active")) return;
  try {
    if (!meterTabId) meterTabId = (await getLiveTab())?.id ?? null;
    if (!meterTabId) return;
    const r = await chrome.tabs.sendMessage(meterTabId, { type: "TLG_LEVELS" });
    const L = r && r.levels;
    if (!L || !r.armed) {
      videoMeterEl.style.width = secMeterEl.style.width = "0%";
      secSignalEl.textContent =
        L && L.sysNeedsClick
          ? SYS_CLICK_MSG
          : L && L.secError
            ? "⚠ " + L.secError
            : audioSettings.secDeviceId === SYSTEM_AUDIO_ID && L && !L.sysNeedsClick
              ? "✅ Som do PC capturado — entra na LIVE quando ela começar."
              : "Sinal: aparece quando a câmera virtual estiver ligada (depois do COMEÇAR).";
      return;
    }
    if (L.sysNeedsClick) {
      videoMeterEl.style.width = pct(L.video) + "%";
      secMeterEl.style.width = "0%";
      secSignalEl.textContent = (L.secError ? "⚠ " + L.secError + " " : "") + SYS_CLICK_MSG;
      return;
    }
    videoMeterEl.style.width = pct(L.video) + "%";
    secMeterEl.style.width = pct(L.sec) + "%";
    if (L.ctx === "suspended") {
      secSignalEl.textContent = "⚠ Som bloqueado pelo Chrome: clique uma vez na página do TikTok para liberar.";
    } else if (L.secError) {
      secSignalEl.textContent = "⚠ " + L.secError;
    } else if (!audioSettings.secDeviceId) {
      secSignalEl.textContent = "Sinal: nenhuma fonte secundária escolhida.";
    } else if (!L.secActive) {
      secSignalEl.textContent = "Sinal: ligando a fonte…";
    } else if (!L.sec || L.sec < 0.002) {
      if (!silentSince) silentSince = Date.now();
      secSignalEl.textContent =
        Date.now() - silentSince > 3000
          ? "⚠ Sem sinal nesta fonte: nenhum som está chegando nela. Toque a música e direcione o som para esta entrada (veja a dica abaixo)."
          : "Sinal: aguardando…";
    } else {
      silentSince = 0;
      secSignalEl.textContent = "✅ Sinal chegando na LIVE.";
    }
  } catch {
    meterTabId = null;
  }
}
setInterval(pollLevels, 300);

async function uploadVideo(tabId, saved) {
  const file = saved.file;
  const total = Math.max(1, Math.ceil(file.size / CHUNK_BYTES));
  const uploadId = saved.id + "|" + Date.now();
  const totalMb = (file.size / 1024 / 1024).toFixed(0);
  const t0 = Date.now();
  const read = (i) => blobToBase64(file.slice(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES));
  let next = read(0);
  for (let i = 0; i < total; i++) {
    const doneMb = ((i * CHUNK_BYTES) / 1024 / 1024).toFixed(0);
    setVideoStatus(
      `Enviando vídeo para a aba (só na 1ª vez)… ${Math.round((i / total) * 100)}% · ${doneMb}/${totalMb} MB`
    );
    const b64 = await next;
    if (i + 1 < total) next = read(i + 1); // lê o próximo enquanto este é enviado
    const res = await chrome.tabs.sendMessage(tabId, {
      type: "TLG_VIDEO_CHUNK",
      id: uploadId,
      index: i,
      total,
      name: file.name,
      mime: file.type || "video/mp4",
      fileId: saved.id,
      b64,
    });
    if (!res || !res.ok) throw new Error((res && res.error) || "A aba não recebeu o vídeo.");
  }
  await panelLog("video:upload", { mb: Number(totalMb), chunks: total, seconds: Math.round((Date.now() - t0) / 100) / 10 });
}

startLiveBtn.addEventListener("click", async () => {
  startLiveBtn.disabled = true;
  try {
    const saved = await showSavedVideo();
    if (!saved || !saved.file) return setVideoStatus("Escolha um vídeo primeiro.", true);

    const tab = await getLiveTab();
    if (!tab) return setVideoStatus("Abra o Console de LIVE do TikTok Shop nesta janela e tente de novo.", true);
    await panelLog("live:start", { tab: tab.id, practice: practiceInput.checked });

    let st;
    try {
      st = await chrome.tabs.sendMessage(tab.id, { type: "TLG_CAM_STATUS" });
    } catch {
      st = null;
    }
    if (!st || !st.ok) {
      return setVideoStatus("A aba do TikTok não respondeu. Dê F5 nela (depois de recarregar a extensão) e tente de novo.", true);
    }

    // A aba guarda o vídeo depois do 1º envio: se já tem este, não envia de novo
    if (st.hasVideo && st.fileId === saved.id) {
      await panelLog("video:already-in-tab", { name: saved.file.name });
    } else {
      await uploadVideo(tab.id, saved);
    }

    // timer: um timer antigo já vencido encerraria a LIVE nova na hora
    const timerNow = await chrome.storage.local.get(LOCAL_DEFAULTS);
    const timerExpired = timerNow.timerRunning && Number(timerNow.timerEndAt) <= Date.now();
    if (timerExpired || (startTimerTooInput.checked && !practiceInput.checked && timerNow.timerRunning)) {
      await chrome.storage.local.set({ timerRunning: false, timerEndAt: 0, timerFinished: false });
      stopTick();
      await refreshTimerFromStorage();
    }

    setVideoStatus(practiceInput.checked ? "Abrindo LIVE de Prática…" : "Iniciando a LIVE… (pode levar até 30 s)");
    const res = await chrome.tabs.sendMessage(tab.id, {
      type: "TLG_START_LIVE",
      title: liveTitleInput.value.trim(),
      practice: practiceInput.checked,
      audio: audioForPage(),
    });
    await panelLog("live:result", res);

    if (!res || !res.ok) {
      return setVideoStatus("Não deu para iniciar: " + ((res && res.error) || "sem resposta da aba."), true);
    }

    const notes = [];
    if (liveTitleInput.value.trim() && !res.titleDone) notes.push("o campo de título não apareceu, então o título não foi preenchido");
    if (res.black) notes.push("⚠ a imagem da LIVE parece preta — copie o log na aba Live Guard e mande no chat");
    if (res.muted) notes.push("o vídeo está sem som (clique uma vez na página do TikTok e aperte COMEÇAR de novo)");
    setVideoStatus(
      (res.live ? "✅ LIVE no ar com o vídeo em loop." : "Comando enviado: confira a aba do TikTok.") +
        (notes.length ? " Obs.: " + notes.join("; ") + "." : "")
    );

    if (res.live && startTimerTooInput.checked && !practiceInput.checked) {
      await startTimer();
    }
  } catch (e) {
    setVideoStatus("Erro: " + (e && e.message ? e.message : e), true);
    await panelLog("live:error", String(e && e.message ? e.message : e));
  } finally {
    startLiveBtn.disabled = false;
  }
});

toggleBtn.addEventListener("click", async () => {
  const data = await chrome.storage.sync.get(SYNC_DEFAULTS);
  const enabled = !data.enabled;
  await chrome.storage.sync.set({
    enabled,
    lastEvent: enabled
      ? "Ligado em " + new Date().toLocaleTimeString("pt-BR")
      : "Desligado em " + new Date().toLocaleTimeString("pt-BR"),
  });
  applyToggleUI(toggleBtn, enabled);
  setStatus(
    enabled
      ? "Ativo — monitorando violações no dashboard."
      : "Proteção de violação desligada."
  );
});

hudToggleBtn.addEventListener("click", async () => {
  const data = await chrome.storage.sync.get(SYNC_DEFAULTS);
  const currentlyOn = data.hudEnabled !== false;
  const newVal = !currentlyOn;
  await chrome.storage.sync.set({ hudEnabled: newVal });
  applyToggleUI(hudToggleBtn, newVal);
  setStatus(newVal ? "Bolhas na tela LIGADAS." : "Bolhas na tela DESLIGADAS.");
});

const hudForceBtn = document.getElementById("hudForce");
if (hudForceBtn) {
  hudForceBtn.addEventListener("click", async () => {
    await chrome.storage.sync.set({
      hudEnabled: true,
      lastEvent:
        new Date().toLocaleTimeString("pt-BR") +
        " — Bolhas forçadas. Dê F5 na aba do TikTok.",
    });
    applyToggleUI(hudToggleBtn, true);
    setStatus(
      "Bolhas LIGADAS. Agora vá na aba do dashboard e aperte F5 (atualizar a página)."
    );
  });
}

saveBtn.addEventListener("click", async () => {
  const clickDelayMs = Math.min(
    15000,
    Math.max(500, Number(delayInput.value) || SYNC_DEFAULTS.clickDelayMs)
  );
  const detectDelayMs = Math.min(
    15000,
    Math.max(0, Number(detectDelayInput.value) || 0)
  );
  delayInput.value = clickDelayMs;
  detectDelayInput.value = detectDelayMs;
  await chrome.storage.sync.set({ clickDelayMs, detectDelayMs });
  setStatus(
    `Delays salvos: detectar ${detectDelayMs} ms · cliques ${clickDelayMs} ms`
  );
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync") {
    if (changes.enabled) applyToggleUI(toggleBtn, Boolean(changes.enabled.newValue));
    if (changes.hudEnabled) {
      applyToggleUI(hudToggleBtn, changes.hudEnabled.newValue !== false);
    }
    if (changes.lastEvent?.newValue) setStatus(changes.lastEvent.newValue);
  }
  if (area === "local") {
    if (
      changes.timerRunning ||
      changes.timerEndAt ||
      changes.timerFinished ||
      changes.timerHours
    ) {
      refreshTimerFromStorage();
    }
    if (changes.debugLogs) {
      refreshLogs();
    }
  }
});

const logBox = document.getElementById("logBox");
const logCount = document.getElementById("logCount");
const logCopy = document.getElementById("logCopy");
const logClear = document.getElementById("logClear");
const logPing = document.getElementById("logPing");
const logForce = document.getElementById("logForce");

async function panelLog(action, detail) {
  const ts = new Date().toLocaleTimeString("pt-BR", { hour12: false });
  let extra = "";
  if (detail !== undefined) {
    try {
      extra =
        typeof detail === "string" ? detail : " → " + JSON.stringify(detail);
    } catch {
      extra = " → " + String(detail);
    }
  }
  const line = `[${ts}] [panel] ${action}${extra.startsWith(" →") ? extra : extra ? " → " + extra : ""}`;
  try {
    const data = await chrome.storage.local.get({ debugLogs: [] });
    const logs = Array.isArray(data.debugLogs) ? data.debugLogs : [];
    logs.push(line);
    while (logs.length > 250) logs.shift();
    await chrome.storage.local.set({ debugLogs: logs });
  } catch {
    /* ignore */
  }
  await refreshLogs();
}

async function refreshLogs() {
  if (!logBox) return;
  const data = await chrome.storage.local.get({ debugLogs: [] });
  const logs = Array.isArray(data.debugLogs) ? data.debugLogs : [];
  const text = logs.join("\n");
  const atBottom =
    logBox.scrollTop + logBox.clientHeight >= logBox.scrollHeight - 40;
  logBox.value = text || "(vazio — abra o dashboard e dê F5)";
  if (logCount) logCount.textContent = String(logs.length);
  if (atBottom || !text) logBox.scrollTop = logBox.scrollHeight;
}

async function sendToTikTokTabs(message) {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: ["https://shop.tiktok.com/*"] });
  } catch (e) {
    await panelLog("tabs.query ERROR", String(e));
    return [];
  }
  await panelLog("tabs.query", { count: tabs.length, urls: tabs.map((t) => t.url) });
  const results = [];
  for (const tab of tabs) {
    try {
      const res = await chrome.tabs.sendMessage(tab.id, message);
      results.push({ tabId: tab.id, url: tab.url, res });
      await panelLog("tabs.sendMessage OK", { tabId: tab.id, res });
    } catch (e) {
      results.push({ tabId: tab.id, url: tab.url, error: String(e) });
      await panelLog("tabs.sendMessage FAIL", {
        tabId: tab.id,
        url: tab.url,
        error: String(e && e.message ? e.message : e),
      });
    }
  }
  if (!tabs.length) {
    await panelLog(
      "AVISO",
      "Nenhuma aba shop.tiktok.com aberta. Abra o dashboard e dê F5."
    );
  }
  return results;
}

if (logCopy) {
  logCopy.addEventListener("click", async () => {
    const text = logBox ? logBox.value : "";
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Log copiado! Cole no chat.");
    } catch {
      if (logBox) {
        logBox.focus();
        logBox.select();
        document.execCommand("copy");
        setStatus("Log selecionado — Ctrl+C para copiar.");
      }
    }
  });
}

if (logClear) {
  logClear.addEventListener("click", async () => {
    await chrome.storage.local.set({ debugLogs: [] });
    await panelLog("log:cleared");
    setStatus("Log limpo.");
  });
}

if (logPing) {
  logPing.addEventListener("click", async () => {
    await panelLog("Ping:start");
    await sendToTikTokTabs({ type: "TLG_PING" });
    setStatus("Ping enviado — veja o log abaixo.");
  });
}

if (logForce) {
  logForce.addEventListener("click", async () => {
    await chrome.storage.sync.set({ hudEnabled: true });
    applyToggleUI(hudToggleBtn, true);
    await panelLog("ForceHUD:start");
    const results = await sendToTikTokTabs({ type: "TLG_FORCE_HUD" });
    if (!results.length) {
      setStatus("Nenhuma aba TikTok. Abra o dashboard e F5, depois Force de novo.");
    } else {
      setStatus("Force HUD enviado — confira o log e o canto superior direito.");
    }
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.debugLogs) {
    refreshLogs();
  }
});

async function load() {
  const sync = await chrome.storage.sync.get(SYNC_DEFAULTS);
  applyToggleUI(toggleBtn, Boolean(sync.enabled));
  applyToggleUI(hudToggleBtn, sync.hudEnabled !== false);
  delayInput.value = sync.clickDelayMs ?? SYNC_DEFAULTS.clickDelayMs;
  detectDelayInput.value = sync.detectDelayMs ?? SYNC_DEFAULTS.detectDelayMs;
  setStatus(
    sync.lastEvent ||
      (sync.enabled
        ? "Ativo — monitorando violações."
        : "Desligado — use o timer e/ou ligue a proteção.")
  );

  await refreshTimerFromStorage();
  const local = await chrome.storage.local.get(LOCAL_DEFAULTS);
  if (local.timerRunning) startLocalTick();

  const prefs = await chrome.storage.local.get({ panelTab: "live", liveTitle: "", livePractice: false, liveStartTimer: true });
  showTab(["guard", "reply"].includes(prefs.panelTab) ? prefs.panelTab : "live");
  liveTitleInput.value = prefs.liveTitle || "";
  practiceInput.checked = !!prefs.livePractice;
  startTimerTooInput.checked = prefs.liveStartTimer !== false;
  await showSavedVideo();

  const a = await chrome.storage.local.get({ liveAudio: AUDIO_DEFAULTS });
  audioSettings = { ...AUDIO_DEFAULTS, ...(a.liveAudio || {}) };
  paintAudio();
  refreshAudioDevices();

  await panelLog("panel:open", { version: chrome.runtime.getManifest().version });
  await refreshLogs();
  setInterval(refreshLogs, 1000);
}

load();
