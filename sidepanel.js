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

timerStartBtn.addEventListener("click", async () => {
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
});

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

const startVideoLiveBtn = document.getElementById("startVideoLive");
const videoFileInput = document.getElementById("videoFile");
const videoTitleInput = document.getElementById("videoTitle");
const videoStatusEl = document.getElementById("videoStatus");

if (startVideoLiveBtn) {
  startVideoLiveBtn.addEventListener("click", async () => {
    const file = videoFileInput?.files?.[0];
    const title = (videoTitleInput?.value || "").trim() || "Live";
    if (!file) {
      if (videoStatusEl) videoStatusEl.textContent = "Selecione um arquivo de vídeo primeiro.";
      setStatus("Selecione um vídeo.");
      return;
    }
    if (videoStatusEl) videoStatusEl.textContent = "Enviando comando para a página do TikTok…";
    setStatus("Preparando live com vídeo…");

    const results = await sendToTikTokTabs({
      type: "TLG_START_VIDEO_LIVE",
      title,
      fileName: file.name,
      fileSize: file.size,
    });

    if (!results.length) {
      if (videoStatusEl) videoStatusEl.textContent = "Nenhuma aba do TikTok Shop aberta. Abra o dashboard e tente de novo.";
      setStatus("Abra o dashboard do TikTok Shop.");
    } else {
      if (videoStatusEl) videoStatusEl.textContent = "Comando enviado. Na aba do TikTok, selecione o mesmo vídeo se pedir, e aguarde a live subir.";
      setStatus("Comando de live com vídeo enviado.");
    }
  });
}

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

  await panelLog("panel:open", { version: chrome.runtime.getManifest().version });
  await refreshLogs();
  setInterval(refreshLogs, 1000);
}

load();
