(() => {
  "use strict";

  // Ao atualizar a extensão com a LIVE no ar, o background injeta esta versão
  // nova na aba (sem F5). A cópia antiga desta mesma extensão para sozinha.
  const EXT_ID = chrome.runtime.id;
  const INSTANCE = Math.random().toString(36).slice(2);
  const shutdownHooks = [];
  document.addEventListener("tlg-content-start", (e) => {
    const d = e.detail || {};
    if (d.ext === EXT_ID && d.instance !== INSTANCE) {
      shutdownHooks.splice(0).forEach((fn) => {
        try {
          fn();
        } catch (_) {}
      });
    }
  });
  setTimeout(() => {
    document.dispatchEvent(new CustomEvent("tlg-content-start", { detail: { ext: EXT_ID, instance: INSTANCE } }));
  }, 0);

  const SYNC_DEFAULTS = {
    enabled: false,
    clickDelayMs: 2000,
    detectDelayMs: 1500,
    hudEnabled: true,
  };

  const LOCAL_DEFAULTS = {
    timerHours: 8,
    timerEndAt: 0,
    timerRunning: false,
    timerFinished: false,
  };

  const HUD_ID = "tlg-floating-hud";
  const HUD_STYLE_ID = "tlg-floating-hud-style";
  const COOLDOWN_MS = 45_000;
  const MAX_LOGS = 250;

  /** @type {{ enabled: boolean, clickDelayMs: number, detectDelayMs: number, hudEnabled: boolean }} */
  let settings = { ...SYNC_DEFAULTS };
  /** @type {{ timerHours: number, timerEndAt: number, timerRunning: boolean, timerFinished: boolean }} */
  let timer = { ...LOCAL_DEFAULTS };

  let ending = false;
  let lastTriggerAt = 0;
  let bootstrapped = false;
  let lastHudSnapshot = "";
  let logQueue = [];
  let logFlushTimer = null;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function nowTs() {
    try {
      return new Date().toLocaleTimeString("pt-BR", { hour12: false }) +
        "." +
        String(Date.now() % 1000).padStart(3, "0");
    } catch {
      return String(Date.now());
    }
  }

  /** Log visível no painel da extensão (rodapé) + Console */
  function debugLog(action, detail) {
    let extra = "";
    if (detail !== undefined && detail !== null) {
      try {
        extra =
          typeof detail === "string"
            ? detail
            : JSON.stringify(detail, (_, v) =>
                typeof v === "bigint" ? String(v) : v
              );
      } catch {
        extra = String(detail);
      }
      if (extra.length > 400) extra = extra.slice(0, 400) + "…";
    }
    const line = `[${nowTs()}] [content] ${action}${extra ? " → " + extra : ""}`;
    console.info("[TikTok Live Guard]", line);
    logQueue.push(line);
    scheduleLogFlush();
  }

  function scheduleLogFlush() {
    if (logFlushTimer) return;
    logFlushTimer = setTimeout(flushLogs, 200);
  }

  async function flushLogs() {
    logFlushTimer = null;
    if (!logQueue.length) return;
    const batch = logQueue.splice(0, logQueue.length);
    try {
      const data = await chrome.storage.local.get({ debugLogs: [] });
      const logs = Array.isArray(data.debugLogs) ? data.debugLogs : [];
      for (const l of batch) logs.push(l);
      while (logs.length > MAX_LOGS) logs.shift();
      await chrome.storage.local.set({ debugLogs: logs });
    } catch (e) {
      console.warn("[TikTok Live Guard] falha ao gravar log", e);
    }
  }

  async function loadAll() {
    try {
      debugLog("loadAll:start");
      const [sync, local] = await Promise.all([
        chrome.storage.sync.get(SYNC_DEFAULTS),
        chrome.storage.local.get(LOCAL_DEFAULTS),
      ]);
      settings = {
        enabled: Boolean(sync.enabled),
        clickDelayMs: Number(sync.clickDelayMs) || SYNC_DEFAULTS.clickDelayMs,
        detectDelayMs: Number(sync.detectDelayMs) || SYNC_DEFAULTS.detectDelayMs,
        hudEnabled: sync.hudEnabled !== false,
      };
      timer = {
        timerHours: Number(local.timerHours) || 8,
        timerEndAt: Number(local.timerEndAt) || 0,
        timerRunning: Boolean(local.timerRunning),
        timerFinished: Boolean(local.timerFinished),
      };
      debugLog("loadAll:ok", {
        enabled: settings.enabled,
        hudEnabled: settings.hudEnabled,
        clickDelayMs: settings.clickDelayMs,
        detectDelayMs: settings.detectDelayMs,
        timerRunning: timer.timerRunning,
        timerHours: timer.timerHours,
        timerEndAt: timer.timerEndAt,
        url: location.href,
        readyState: document.readyState,
        hasBody: !!document.body,
      });
    } catch (e) {
      debugLog("loadAll:ERROR", String(e && e.message ? e.message : e));
      settings = { ...SYNC_DEFAULTS };
      timer = { ...LOCAL_DEFAULTS };
    }
  }

  async function logEvent(msg) {
    debugLog("event", msg);
    try {
      await chrome.storage.sync.set({
        lastEvent: `${new Date().toLocaleTimeString("pt-BR")} — ${msg}`,
      });
    } catch {
      /* ignore */
    }
  }

  function formatMs(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
  }

  function isLiveRunning() {
    return Boolean(document.querySelector(".arco-icon-im_close_chat"));
  }

  // Bolinha de violação = bolinha vermelha em cima do ícone de alerta (triângulo).
  // O TikTok também põe bolinhas vermelhas de "novidade" nos botões de oferta
  // (Oferta em grupo, Corte de preço, Cupom…) e na setinha "mais" — essas são
  // ignoradas, senão qualquer LIVE era encerrada logo que começava.
  const WARNING_ICON_RE = /warn|exclam|alert|triangle|risk|violat|caution|attention/i;
  function hasViolationBadge() {
    for (const dot of document.querySelectorAll(".m4b-badge .m4b-badge-dot")) {
      const badge = dot.closest(".m4b-badge");
      if (!badge) continue;
      if (badge.closest("button, .arco-btn")) continue;
      if ((badge.innerText || "").trim()) continue;
      const icons = [...badge.querySelectorAll("svg, [class*='icon']")].map(
        (el) => String(el.getAttribute("class") || "") + " " + String(el.getAttribute("data-icon") || "")
      );
      if (icons.some((c) => /arco-icon-down|arco-icon-up|arco-icon-more/.test(c))) continue;
      if (icons.some((c) => WARNING_ICON_RE.test(c))) return true;
    }
    return false;
  }

  function hasViolationAlert() {
    const alert = document.querySelector(
      '.m4b-alert-error[role="alert"], [data-tid="m4b_alert"].m4b-alert-error'
    );
    if (alert) return true;
    const nodes = document.querySelectorAll(
      '[data-tid="m4b_drawer"] .m4b-alert, .arco-drawer .m4b-alert, [role="alert"]'
    );
    for (const el of nodes) {
      const t = (el.textContent || "").toLowerCase();
      if (t.includes("violação") || t.includes("violacao")) return true;
    }
    return false;
  }

  function normalizeLabel(s) {
    return (s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function readMetric(matchers) {
    const list = Array.isArray(matchers) ? matchers : [matchers];
    const cards = document.querySelectorAll(
      '#guide-step-2 > div, [class*="metricCard"], [class*="index-module_metricCard"]'
    );

    for (const card of cards) {
      const labelEl =
        card.querySelector('[class*="index-module_name"]') ||
        card.querySelector(".text-body-s-medium") ||
        card.querySelector('[class*="name"]');
      if (!labelEl) continue;

      const label = normalizeLabel(labelEl.textContent);
      if (!list.some((m) => label.includes(normalizeLabel(m)))) continue;

      const dataEl =
        card.querySelector('[class*="index-module_data"]') ||
        card.querySelector('[class*="data"]') ||
        card;

      const candidates = dataEl.querySelectorAll("div");
      for (const c of candidates) {
        const raw = (c.textContent || "").trim();
        if (!raw) continue;
        if (c.querySelector("svg")) continue;
        const cn = String(c.className || "");
        if (
          cn.includes("compareData") ||
          cn.includes("text-function-error") ||
          cn.includes("text-function-success")
        ) {
          continue;
        }
        if (/^R\$\s*[\d.,]+$/i.test(raw) || /^\d+([.,]\d+)?$/.test(raw)) {
          return raw;
        }
      }

      const lines = (dataEl.innerText || "").trim().split(/\n+/);
      for (const line of lines) {
        const t = line.trim();
        if (/^\d+([.,]\d+)?$/.test(t) || /^R\$\s*[\d.,]+$/i.test(t)) return t;
      }
    }
    return "—";
  }

  function scrapeLiveMetrics() {
    return {
      viewers: readMetric(["espectadores atuais", "espectadores"]),
      clicks: readMetric(["cliques no produto", "cliques"]),
      sales: readMetric([
        "itens atribuidos vendidos",
        "itens atribuídos vendidos",
        "vendidos",
        "itens vendidos",
      ]),
    };
  }

  function getTimerDisplay() {
    if (timer.timerRunning && timer.timerEndAt > 0) {
      const rem = timer.timerEndAt - Date.now();
      if (rem <= 0) return { text: "00:00:00", urgent: true, active: false };
      return {
        text: formatMs(rem),
        urgent: rem <= 5 * 60 * 1000,
        active: true,
      };
    }
    if (timer.timerFinished) {
      return { text: "00:00:00", urgent: true, active: false };
    }
    return { text: "--:--:--", urgent: false, active: false };
  }

  function getMountParent() {
    if (document.documentElement) return document.documentElement;
    if (document.body) return document.body;
    return null;
  }

  function injectHudStyles() {
    let style = document.getElementById(HUD_STYLE_ID);
    if (!style) {
      style = document.createElement("style");
      style.id = HUD_STYLE_ID;
      const host = document.head || document.documentElement;
      if (!host) {
        debugLog("hud:injectStyles:FAIL", "sem head/documentElement");
        return false;
      }
      host.appendChild(style);
      debugLog("hud:injectStyles:created", host.tagName);
    }
    style.textContent = `
      #${HUD_ID} {
        position: fixed !important;
        top: 72px !important;
        right: 16px !important;
        bottom: auto !important;
        left: auto !important;
        z-index: 2147483647 !important;
        display: flex !important;
        flex-direction: column !important;
        gap: 10px !important;
        align-items: flex-end !important;
        pointer-events: none !important;
        font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif !important;
        margin: 0 !important;
        padding: 0 !important;
        width: auto !important;
        height: auto !important;
        opacity: 1 !important;
        visibility: visible !important;
        transform: none !important;
      }
      #${HUD_ID} .tlg-bubble {
        pointer-events: auto !important;
        min-width: 140px !important;
        padding: 12px 16px !important;
        border-radius: 16px !important;
        color: #fff !important;
        box-shadow: 0 10px 32px rgba(0,0,0,.45) !important;
        animation: tlg-float 4.5s ease-in-out infinite !important;
        display: block !important;
        opacity: 1 !important;
        visibility: visible !important;
      }
      #${HUD_ID} .tlg-label {
        display: block !important;
        font-size: 10px !important;
        font-weight: 700 !important;
        opacity: .9 !important;
        margin-bottom: 3px !important;
        color: #fff !important;
      }
      #${HUD_ID} .tlg-value {
        display: block !important;
        font-size: 24px !important;
        font-weight: 800 !important;
        font-family: ui-monospace, Consolas, monospace !important;
        color: #fff !important;
      }
      #${HUD_ID} .tlg-timer {
        background: #111820 !important;
        border: 2px solid #25f4ee !important;
      }
      #${HUD_ID} .tlg-timer.tlg-active .tlg-value { color: #25f4ee !important; }
      #${HUD_ID} .tlg-timer.tlg-urgent {
        border-color: #fe2c55 !important;
      }
      #${HUD_ID} .tlg-timer.tlg-urgent .tlg-value { color: #fe2c55 !important; }
      #${HUD_ID} .tlg-viewers {
        background: #2a1a4a !important;
        border: 2px solid #b48cff !important;
      }
      #${HUD_ID} .tlg-sales {
        background: #143526 !important;
        border: 2px solid #50dc8c !important;
      }
      #${HUD_ID} .tlg-clicks {
        background: #3a2a10 !important;
        border: 2px solid #ffbe50 !important;
      }
      @keyframes tlg-float {
        0%, 100% { transform: translateY(0) translateX(0); }
        25% { transform: translateY(-6px) translateX(3px); }
        50% { transform: translateY(-2px) translateX(-4px); }
        75% { transform: translateY(-8px) translateX(2px); }
      }
    `;
    return true;
  }

  function ensureHud() {
    if (!injectHudStyles()) {
      debugLog("hud:ensureHud:abort", "styles falharam");
      return null;
    }

    let root = document.getElementById(HUD_ID);
    if (root && root.isConnected) {
      return root;
    }

    debugLog("hud:ensureHud:create");

    if (root && !root.isConnected) {
      debugLog("hud:ensureHud:staleNode", "removendo nó desconectado");
      try {
        root.remove();
      } catch (e) {
        debugLog("hud:ensureHud:staleRemoveError", String(e));
      }
    }

    const parent = getMountParent();
    if (!parent) {
      debugLog("hud:ensureHud:FAIL", "sem parent para montar (html/body null)");
      return null;
    }

    root = document.createElement("div");
    root.id = HUD_ID;
    root.setAttribute("data-tlg", "hud");
    root.setAttribute(
      "style",
      "position:fixed;top:72px;right:16px;z-index:2147483647;display:flex;flex-direction:column;gap:10px;align-items:flex-end;pointer-events:none;opacity:1;visibility:visible;"
    );
    root.innerHTML = `
      <div class="tlg-bubble tlg-timer" data-k="timer" style="pointer-events:auto;min-width:140px;padding:12px 16px;border-radius:16px;background:#111820;border:2px solid #25f4ee;color:#fff">
        <span class="tlg-label" style="display:block;font-size:10px;font-weight:700">⏱ Tempo restante</span>
        <span class="tlg-value" data-v="timer" style="display:block;font-size:24px;font-weight:800;font-family:monospace">--:--:--</span>
      </div>
      <div class="tlg-bubble tlg-viewers" data-k="viewers" style="pointer-events:auto;min-width:140px;padding:12px 16px;border-radius:16px;background:#2a1a4a;border:2px solid #b48cff;color:#fff">
        <span class="tlg-label" style="display:block;font-size:10px;font-weight:700">👁 Espectadores</span>
        <span class="tlg-value" data-v="viewers" style="display:block;font-size:24px;font-weight:800;font-family:monospace">—</span>
      </div>
      <div class="tlg-bubble tlg-sales" data-k="sales" style="pointer-events:auto;min-width:140px;padding:12px 16px;border-radius:16px;background:#143526;border:2px solid #50dc8c;color:#fff">
        <span class="tlg-label" style="display:block;font-size:10px;font-weight:700">🛒 Vendas</span>
        <span class="tlg-value" data-v="sales" style="display:block;font-size:24px;font-weight:800;font-family:monospace">—</span>
      </div>
      <div class="tlg-bubble tlg-clicks" data-k="clicks" style="pointer-events:auto;min-width:140px;padding:12px 16px;border-radius:16px;background:#3a2a10;border:2px solid #ffbe50;color:#fff">
        <span class="tlg-label" style="display:block;font-size:10px;font-weight:700">👆 Cliques</span>
        <span class="tlg-value" data-v="clicks" style="display:block;font-size:24px;font-weight:800;font-family:monospace">—</span>
      </div>
    `;

    try {
      parent.appendChild(root);
      debugLog("hud:ensureHud:mounted", {
        parent: parent.tagName,
        inDom: !!document.getElementById(HUD_ID),
        rect: safeRect(root),
        children: root.children.length,
      });
    } catch (e) {
      debugLog("hud:ensureHud:appendERROR", String(e && e.message ? e.message : e));
      return null;
    }
    return root;
  }

  function safeRect(el) {
    try {
      const r = el.getBoundingClientRect();
      return {
        top: Math.round(r.top),
        right: Math.round(r.right),
        bottom: Math.round(r.bottom),
        left: Math.round(r.left),
        w: Math.round(r.width),
        h: Math.round(r.height),
      };
    } catch {
      return null;
    }
  }

  function removeHud(reason) {
    const root = document.getElementById(HUD_ID);
    if (root) {
      root.remove();
      debugLog("hud:removeHud", reason || "ok");
    } else {
      debugLog("hud:removeHud", "já não existia · " + (reason || ""));
    }
  }

  function updateHud(reason) {
    const why = reason || "tick";
    try {
      if (!settings.hudEnabled) {
        if (document.getElementById(HUD_ID)) {
          removeHud("hudEnabled=false");
        } else if (
          why === "bootstrap" ||
          why === "storage" ||
          why === "force" ||
          why === "heartbeat"
        ) {
          debugLog("hud:updateHud:skip", "hudEnabled=false · " + why);
        }
        return;
      }

      // ensureHud já loga; start só em eventos importantes
      if (
        why === "bootstrap" ||
        why === "force" ||
        why === "storage" ||
        why.startsWith("retry") ||
        why === "mutation-recreate"
      ) {
        debugLog("hud:updateHud:start", why);
      }

      const root = ensureHud();
      if (!root) {
        debugLog("hud:updateHud:FAIL", "ensureHud retornou null · " + why);
        return;
      }

      const t = getTimerDisplay();
      const metrics = scrapeLiveMetrics();
      const snap = JSON.stringify({
        timer: t.text,
        viewers: metrics.viewers,
        sales: metrics.sales,
        clicks: metrics.clicks,
        live: isLiveRunning(),
      });

      const timerBubble = root.querySelector(".tlg-timer");
      const timerVal = root.querySelector('[data-v="timer"]');
      const viewersVal = root.querySelector('[data-v="viewers"]');
      const salesVal = root.querySelector('[data-v="sales"]');
      const clicksVal = root.querySelector('[data-v="clicks"]');

      if (timerVal) timerVal.textContent = t.text;
      if (timerBubble) {
        timerBubble.classList.toggle("tlg-active", t.active);
        timerBubble.classList.toggle("tlg-urgent", t.urgent);
      }
      if (viewersVal) viewersVal.textContent = metrics.viewers;
      if (salesVal) salesVal.textContent = metrics.sales;
      if (clicksVal) clicksVal.textContent = metrics.clicks;

      // Loga valores quando mudam, ou em bootstrap/force/storage/heartbeat
      const verbose =
        why === "bootstrap" ||
        why === "force" ||
        why === "storage" ||
        why === "heartbeat" ||
        why.startsWith("retry") ||
        why === "mutation-recreate" ||
        why === "guard" && snap !== lastHudSnapshot;

      if (snap !== lastHudSnapshot || verbose) {
        lastHudSnapshot = snap;
        debugLog("hud:updateHud:values", {
          why,
          ...JSON.parse(snap),
          rect: safeRect(root),
          inDom: !!document.getElementById(HUD_ID),
          computedDisplay: root && getComputedStyle(root).display,
          computedVisibility: root && getComputedStyle(root).visibility,
          computedOpacity: root && getComputedStyle(root).opacity,
          computedZ: root && getComputedStyle(root).zIndex,
        });
      }
    } catch (e) {
      debugLog("hud:updateHud:ERROR", String(e && e.stack ? e.stack : e));
    }
  }

  function getEndLiveButton() {
    const icon = document.querySelector(".arco-icon-im_close_chat");
    if (!icon) return null;
    return (
      icon.closest(".cursor-pointer") ||
      icon.closest("button") ||
      icon.closest("[role='button']") ||
      icon.parentElement
    );
  }

  function getConfirmButton() {
    const dialog = document.querySelector(
      '.arco-modal-wrapper[role="dialog"], [role="dialog"].arco-modal, .arco-modal[role="dialog"]'
    );
    if (dialog) {
      const primary = dialog.querySelector("button.arco-btn-primary");
      if (primary) return primary;
    }
    const buttons = document.querySelectorAll(
      '.arco-modal-wrapper button, [role="dialog"] button, button.arco-btn-primary'
    );
    for (const b of buttons) {
      if ((b.textContent || "").trim() === "Confirmar") return b;
    }
    return null;
  }

  function clickEl(el) {
    if (!el) return false;
    try {
      el.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window })
      );
      el.dispatchEvent(
        new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window })
      );
      el.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, view: window })
      );
      if (typeof el.click === "function") el.click();
      return true;
    } catch (e) {
      debugLog("click:ERROR", String(e));
      return false;
    }
  }

  async function waitFor(fn, timeoutMs, stepMs = 200) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const v = fn();
      if (v) return v;
      await sleep(stepMs);
    }
    return null;
  }

  async function stopTimerStorage(finished) {
    try {
      await chrome.storage.local.set({
        timerRunning: false,
        timerEndAt: 0,
        timerFinished: Boolean(finished),
      });
    } catch {
      /* ignore */
    }
  }

  async function endLiveNow(reason, opts = {}) {
    const requireProtection = opts.requireProtection !== false && !opts.fromTimer;
    if (ending) return;
    if (requireProtection && !settings.enabled) return;
    if (!isLiveRunning()) {
      await logEvent(`${reason}: LIVE não parece estar no ar.`);
      if (opts.fromTimer) await stopTimerStorage(true);
      return;
    }
    const now = Date.now();
    if (now - lastTriggerAt < COOLDOWN_MS) return;

    ending = true;
    lastTriggerAt = now;
    await logEvent(`${reason}. Encerrando LIVE…`);

    try {
      await sleep(settings.detectDelayMs);
      const endBtn = getEndLiveButton();
      if (!endBtn) {
        await logEvent("Não achei o botão de desligar (power).");
        ending = false;
        return;
      }
      clickEl(endBtn);
      await logEvent("Clique no power. Aguardando modal…");
      await sleep(settings.clickDelayMs);
      const confirmBtn = await waitFor(
        getConfirmButton,
        Math.max(8000, settings.clickDelayMs * 4),
        250
      );
      if (!confirmBtn) {
        await logEvent("Modal não apareceu / Confirmar não encontrado.");
        ending = false;
        return;
      }
      await sleep(settings.clickDelayMs);
      clickEl(confirmBtn);
      await logEvent("LIVE encerrada (Confirmar clicado).");
      await stopTimerStorage(true);
    } catch (e) {
      await logEvent("Erro ao encerrar LIVE: " + (e && e.message ? e.message : String(e)));
    } finally {
      await sleep(settings.clickDelayMs);
      ending = false;
    }
  }

  function checkViolation() {
    if (!settings.enabled || ending) return;
    if (!isLiveRunning()) return;
    if (hasViolationBadge()) {
      endLiveNow("Violação (bolinha no triângulo)", { requireProtection: true });
      return;
    }
    if (hasViolationAlert()) {
      endLiveNow("Violação (alerta no painel)", { requireProtection: true });
    }
  }

  function checkTimer() {
    if (ending) return;
    if (!timer.timerRunning || !timer.timerEndAt) return;
    if (timer.timerEndAt - Date.now() > 0) return;
    endLiveNow(`Timer ${timer.timerHours}h atingido`, {
      fromTimer: true,
      requireProtection: false,
    });
  }

  // Tick do HUD: a cada 1s valores; log completo só se mudou (dentro de updateHud)
  let hudTickCount = 0;
  function checkAll() {
    checkViolation();
    checkTimer();
    hudTickCount += 1;
    // A cada 10 ticks (~10s) força log de heartbeat
    updateHud(hudTickCount % 10 === 0 ? "heartbeat" : "tick");
  }

  let observer = null;
  let pollTimer = null;
  let hudGuard = null;

  function startWatch() {
    stopWatch();
    debugLog("watch:start");

    observer = new MutationObserver(() => {
      checkViolation();
      if (settings.hudEnabled && !document.getElementById(HUD_ID)) {
        debugLog("watch:mutation", "HUD sumiu do DOM — recriando");
        updateHud("mutation-recreate");
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style"],
    });

    pollTimer = setInterval(checkAll, 1000);
    hudGuard = setInterval(() => {
      if (settings.hudEnabled) updateHud("guard");
    }, 2000);

    updateHud("bootstrap");
    debugLog("watch:started", { url: location.href });
  }

  function stopWatch() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (hudGuard) {
      clearInterval(hudGuard);
      hudGuard = null;
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync") {
      if (changes.enabled) {
        settings.enabled = Boolean(changes.enabled.newValue);
        logEvent(settings.enabled ? "Proteção LIGADA" : "Proteção DESLIGADA");
        if (settings.enabled) checkViolation();
      }
      if (changes.clickDelayMs) {
        settings.clickDelayMs =
          Number(changes.clickDelayMs.newValue) || SYNC_DEFAULTS.clickDelayMs;
      }
      if (changes.detectDelayMs) {
        settings.detectDelayMs =
          Number(changes.detectDelayMs.newValue) || SYNC_DEFAULTS.detectDelayMs;
      }
      if (changes.hudEnabled) {
        settings.hudEnabled = changes.hudEnabled.newValue !== false;
        debugLog("storage:hudEnabled", settings.hudEnabled);
        updateHud("storage");
      }
    }
    if (area === "local") {
      if (changes.timerHours) timer.timerHours = Number(changes.timerHours.newValue) || 8;
      if (changes.timerEndAt) timer.timerEndAt = Number(changes.timerEndAt.newValue) || 0;
      if (changes.timerRunning) {
        timer.timerRunning = Boolean(changes.timerRunning.newValue);
        if (timer.timerRunning) logEvent(`Timer ${timer.timerHours}h em execução`);
      }
      if (changes.timerFinished) {
        timer.timerFinished = Boolean(changes.timerFinished.newValue);
      }
      // ignore debugLogs changes to avoid loop
      if (
        changes.timerHours ||
        changes.timerEndAt ||
        changes.timerRunning ||
        changes.timerFinished
      ) {
        checkTimer();
        updateHud("storage-timer");
      }
    }
  });

  // ---------- Live com vídeo: conversa com video-cam.js (MAIN world) ----------
  let camReqSeq = 0;
  const camWaiting = new Map();
  window.addEventListener("message", (ev) => {
    if (ev.source !== window || !ev.data || ev.data.__tlgFromCam !== true) return;
    const d = ev.data;
    if (d.type === "TLG_CAM_USED") debugLog("cam:used", { video: d.video, audio: d.audio });
    if (d.type === "TLG_CAM_SYS") debugLog("cam:system-audio", { event: d.event, label: d.label, error: d.error });
    if (d.type === "TLG_CAM_STALL") debugLog("cam:stall", { t: d.t, paused: d.paused, stuck: d.stuck });
    if (d.reply && camWaiting.has(d.reply)) {
      const done = camWaiting.get(d.reply);
      camWaiting.delete(d.reply);
      done(d);
    }
  });

  function camRequest(data, transfer, timeoutMs) {
    const reqId = "r" + ++camReqSeq + "_" + Date.now();
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        camWaiting.delete(reqId);
        reject(new Error("A câmera virtual não respondeu (dê F5 na aba do TikTok)."));
      }, timeoutMs);
      camWaiting.set(reqId, (d) => {
        clearTimeout(t);
        resolve(d);
      });
      window.postMessage({ __tlgToCam: true, reqId, ...data }, "*", transfer || []);
    });
  }

  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const textOf = (el) => (el && (el.innerText || el.textContent) ? (el.innerText || el.textContent).trim() : "");

  function clickOnce(el) {
    if (!el) return false;
    const opts = { bubbles: true, cancelable: true, view: window };
    el.dispatchEvent(new MouseEvent("mouseover", opts));
    el.dispatchEvent(new MouseEvent("mouseenter", { ...opts, bubbles: false }));
    el.dispatchEvent(new PointerEvent("pointerdown", opts));
    el.dispatchEvent(new MouseEvent("mousedown", opts));
    el.dispatchEvent(new PointerEvent("pointerup", opts));
    el.dispatchEvent(new MouseEvent("mouseup", opts));
    el.dispatchEvent(new MouseEvent("click", opts));
    return true;
  }

  function setInputValue(input, value) {
    const proto = input.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    input.focus();
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.blur();
  }

  function getStartLiveButton() {
    return [...document.querySelectorAll("button")].find(
      (b) => visible(b) && /^iniciar live$/i.test(textOf(b))
    );
  }

  function getAvModal() {
    return [...document.querySelectorAll(".arco-modal")].find(
      (m) => visible(m) && /fonte de v[ií]deo/i.test(textOf(m))
    );
  }

  function findTitleInput(root) {
    const inputs = [...root.querySelectorAll("input[type='text'], input:not([type]), textarea")].filter(visible);
    return (
      inputs.find((i) =>
        /t[íi]tulo|title/i.test(
          (i.placeholder || "") + " " + (i.getAttribute("aria-label") || "") + " " + textOf(i.closest(".arco-form-item, label, div"))
        )
      ) || null
    );
  }

  async function chooseOption(select, matcher, label) {
    const view = select.querySelector(".arco-select-view") || select;
    clickOnce(view);
    const opt = await waitFor(
      () => [...document.querySelectorAll(".arco-select-option")].find((o) => visible(o) && matcher.test(textOf(o))),
      5000
    );
    if (!opt) {
      const seen = [...document.querySelectorAll(".arco-select-option")].filter(visible).map(textOf);
      clickOnce(view); // fecha a lista
      debugLog("live:option-missing", { label, seen });
      return false;
    }
    clickOnce(opt);
    await sleep(600);
    debugLog("live:option-ok", { label, chosen: textOf(opt) });
    return true;
  }

  function sampleLiveImage() {
    const v = [...document.querySelectorAll("video")].find(
      (el) => el.srcObject && visible(el) && el.style.left !== "-10000px"
    );
    if (!v || !v.videoWidth) return { avg: null, size: null };
    try {
      const c = document.createElement("canvas");
      c.width = 27;
      c.height = 48;
      const x = c.getContext("2d");
      x.drawImage(v, 0, 0, 27, 48);
      const d = x.getImageData(0, 0, 27, 48).data;
      let s = 0;
      for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2];
      return { avg: Math.round(s / (d.length / 4) / 3), size: [v.videoWidth, v.videoHeight] };
    } catch (e) {
      return { avg: null, error: String(e && e.message ? e.message : e) };
    }
  }

  async function startLiveFlow({ title, practice, audio }) {
    const step = (s, extra) => debugLog("live:" + s, extra);
    if (isLiveRunning()) return { ok: false, error: "Já existe uma LIVE no ar." };

    // 1) liga a câmera virtual com o vídeo enviado
    step("arm");
    const st = await camRequest({ type: "ARM", audio }, [], 30000);
    if (st.error) return { ok: false, error: st.error };
    if (!st.armed) return { ok: false, error: "A câmera virtual não ligou." };
    step("audio", { secError: st.secError || "", suspended: !!st.audioSuspended, muted: !!st.muted });

    // fecha janelas que atrapalham: resumo da LIVE anterior ("Parabéns…") e
    // avisos promocionais do TikTok ("Aumente as vendas…" → Entendi)
    for (let i = 0; i < 3; i++) {
      const blocker = [...document.querySelectorAll(".arco-modal")].find(
        (m) => visible(m) && !/fonte de v[ií]deo|finalizar live/i.test(textOf(m))
      );
      if (!blocker) break;
      const btn =
        [...blocker.querySelectorAll("button")].find((b) => visible(b) && /^(entendi|ok|got it|fechar|agora n[ãa]o)$/i.test(textOf(b))) ||
        blocker.querySelector(".arco-modal-close-icon");
      if (!btn) break;
      step("close-popup", { text: textOf(blocker).slice(0, 40) });
      clickOnce(btn);
      await sleep(900);
    }

    // 2) abre "Configurações de áudio e vídeo" (Iniciar LIVE ou Prática)
    let modal = getAvModal();
    if (!modal) {
      const startBtn = await waitFor(getStartLiveButton, 8000);
      if (!startBtn) return { ok: false, error: "Botão “Iniciar LIVE” não encontrado. Abra o Console de LIVE." };
      if (practice) {
        const dd = startBtn.parentElement && startBtn.parentElement.querySelector(".m4b-dropdown");
        clickOnce(dd && (dd.querySelector("button, [role=button], svg") || dd));
        const item = await waitFor(
          () => [...document.querySelectorAll("[role=menuitem], .arco-dropdown-menu-item")].find((m) => visible(m) && /pr[áa]tica/i.test(textOf(m))),
          5000
        );
        if (!item) return { ok: false, error: "Opção “Prática” não encontrada." };
        step("click-practice");
        clickOnce(item);
      } else {
        step("click-start-live");
        clickOnce(startBtn);
      }
      modal = await waitFor(getAvModal, 15000);
    }
    if (!modal) return { ok: false, error: "A janela de áudio e vídeo não abriu." };
    await sleep(1200); // deixa a página listar as câmeras

    // 3) título (se o TikTok mostrar o campo nessa janela)
    let titleDone = !title;
    if (title) {
      const ti = findTitleInput(modal);
      if (ti) {
        setInputValue(ti, title);
        titleDone = true;
        step("title-ok");
      }
    }

    // 4) fontes de vídeo e áudio
    const selects = [...modal.querySelectorAll(".arco-select")].filter(visible);
    if (!selects.length) return { ok: false, error: "Campos de fonte não encontrados." };
    const okV = await chooseOption(selects[0], /live guard.*v[ií]deo/i, "video");
    if (!okV) return { ok: false, error: "A câmera “Live Guard – Vídeo em loop” não apareceu na lista. Dê F5 na aba e tente de novo." };
    if (selects[1]) await chooseOption(selects[1], /live guard.*[áa]udio/i, "audio");

    // 5) clica Iniciar
    const go = await waitFor(
      () => [...modal.querySelectorAll("button.arco-btn-primary")].find((b) => visible(b) && !b.disabled && /iniciar|come[çc]ar|go live|start/i.test(textOf(b))),
      10000
    );
    if (!go) return { ok: false, error: "O botão Iniciar não ficou disponível." };
    step("click-iniciar");
    clickOnce(go);

    // 6) espera a LIVE subir (o TikTok pode levar ~30 s). Se aparecer outra
    //    janela (ex.: título/confirmação), preenche e confirma.
    //    O ícone de encerrar pisca por um instante ao clicar, então só conta
    //    como "no ar" se continuar presente 3 s depois.
    const deadline = Date.now() + 60000;
    let liveSince = 0;
    while (Date.now() < deadline) {
      await sleep(700);
      if (isLiveRunning()) {
        if (!liveSince) liveSince = Date.now();
        else if (Date.now() - liveSince >= 3000) break;
        continue;
      }
      liveSince = 0;
      const next = [...document.querySelectorAll(".arco-modal")].find(
        (m) => visible(m) && m !== modal && !/finalizar|encerrar|end live|parab[ée]ns/i.test(textOf(m))
      );
      if (!next) continue;
      if (title && !titleDone) {
        const ti = findTitleInput(next);
        if (ti) {
          setInputValue(ti, title);
          titleDone = true;
          step("title-ok-2");
          await sleep(400);
        }
      }
      const btn = [...next.querySelectorAll("button.arco-btn-primary")].find(
        (b) => visible(b) && !b.disabled && /iniciar|come[çc]ar|go live|start|confirmar/i.test(textOf(b))
      );
      if (btn) {
        step("click-confirm", { text: textOf(btn) });
        clickOnce(btn);
        modal = next;
      }
    }

    const live = isLiveRunning();
    // confere se a imagem da LIVE (player do console) está preta
    let image = null;
    if (live) {
      for (let i = 0; i < 12 && !(image && image.avg > 8); i++) {
        await sleep(1000);
        image = sampleLiveImage();
      }
      step("image", image);
    }
    step("done", { live, titleDone, muted: st.muted });
    return {
      ok: true,
      live,
      titleDone,
      muted: !!st.muted,
      black: !!(image && image.avg !== null && image.avg <= 8),
    };
  }

  // ---------- Fixação automática de produto ----------
  // Com a LIVE no ar: fixa o produto nº N da lista "Comprar agora" e, a cada
  // X segundos, desfixa e fixa de novo (ou clica em "+60 s" para renovar).
  const AUTOPIN_DEFAULTS = { enabled: false, productIndex: 1, intervalSec: 60, method: "repin" };
  let autoPin = { ...AUTOPIN_DEFAULTS };
  const pinState = { lastPinAt: 0, busy: false, wasLive: false, loggedDom: false, lastWarn: "" };
  const PIN_RE = /^(fixar|pin)$/i;
  const UNPIN_RE = /^(desafixar|desfixar|remover fixa[çc][ãa]o|unpin)$/i;
  const EXTEND_RE = /^\+\s*60\s*s?$/i;

  chrome.storage.local.get({ autoPin: AUTOPIN_DEFAULTS }).then((d) => {
    autoPin = { ...AUTOPIN_DEFAULTS, ...(d.autoPin || {}) };
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.autoPin) {
      autoPin = { ...AUTOPIN_DEFAULTS, ...(changes.autoPin.newValue || {}) };
      pinState.lastPinAt = 0;
      debugLog("autopin:settings", autoPin);
    }
  });

  // Duas cópias da extensão no mesmo Chrome: só uma cuida da fixação
  function ownsAutoPin() {
    const me = chrome.runtime.id;
    const raw = document.documentElement.getAttribute("data-tlg-autopin") || "";
    const [owner, ts] = raw.split("|");
    if (owner && owner !== me && Date.now() - Number(ts) < 5000) return false;
    document.documentElement.setAttribute("data-tlg-autopin", me + "|" + Date.now());
    return true;
  }

  // Botões Fixar/Desafixar da lista de produtos, na ordem da lista
  function productPinButtons() {
    return [...document.querySelectorAll("button, [role='button']")].filter((b) => {
      if (!visible(b)) return false;
      const t = textOf(b);
      return PIN_RE.test(t) || UNPIN_RE.test(t);
    });
  }

  function findExtendButton() {
    const hits = [...document.querySelectorAll("button, [role='button'], span, div")].filter(
      (el) => visible(el) && EXTEND_RE.test(textOf(el))
    );
    // pega o elemento mais interno (o próprio botão, não o bloco em volta)
    const inner = hits.filter((el) => !hits.some((o) => o !== el && el.contains(o)));
    const pick = inner[0];
    return (pick && (pick.closest("button, [role='button']") || pick)) || null;
  }

  function logPinDom() {
    if (pinState.loggedDom) return;
    pinState.loggedDom = true;
    const btns = productPinButtons().map((b) => {
      const r = b.getBoundingClientRect();
      return textOf(b) + "@" + Math.round(r.x) + "," + Math.round(r.y);
    });
    const extend = findExtendButton();
    const sixty = [...document.querySelectorAll("button, span")]
      .filter((el) => visible(el) && /60/.test(textOf(el)) && textOf(el).length < 12)
      .map((el) => el.tagName + ":" + textOf(el))
      .slice(0, 8);
    debugLog("autopin:dom", { pinButtons: btns, extend: extend ? textOf(extend) : null, sixty });
  }

  async function confirmIfAsked() {
    await sleep(500);
    const m = [...document.querySelectorAll(".arco-modal")].find(
      (x) => visible(x) && /fixar|pin/i.test(textOf(x)) && !/finalizar live/i.test(textOf(x))
    );
    const ok = m && [...m.querySelectorAll("button.arco-btn-primary")].find((b) => visible(b) && !b.disabled);
    if (ok) {
      debugLog("autopin:confirm", { text: textOf(ok) });
      clickOnce(ok);
    }
  }

  async function checkAutoPin() {
    if (!autoPin.enabled || pinState.busy) return;
    const live = isLiveRunning();
    if (!live) {
      if (pinState.wasLive) debugLog("autopin:live-ended");
      pinState.wasLive = false;
      pinState.lastPinAt = 0;
      return;
    }
    if (!ownsAutoPin()) return;
    if (!pinState.wasLive) {
      pinState.wasLive = true;
      pinState.loggedDom = false;
      debugLog("autopin:live-detected", autoPin);
    }
    logPinDom();

    const idx = Math.max(1, Number(autoPin.productIndex) || 1);
    const interval = Math.max(15, Number(autoPin.intervalSec) || 60) * 1000;
    const btns = productPinButtons();
    const btn = btns[idx - 1];
    if (!btn) {
      const warn = `produto ${idx} não encontrado (${btns.length} botões Fixar na lista)`;
      if (pinState.lastWarn !== warn) debugLog("autopin:missing", warn);
      pinState.lastWarn = warn;
      return;
    }
    pinState.lastWarn = "";
    const pinned = UNPIN_RE.test(textOf(btn));
    const now = Date.now();

    pinState.busy = true;
    try {
      if (!pinned) {
        debugLog("autopin:pin", { product: idx });
        clickOnce(btn);
        await confirmIfAsked();
        pinState.lastPinAt = Date.now();
        return;
      }
      if (!pinState.lastPinAt) pinState.lastPinAt = now; // já estava fixado
      if (now - pinState.lastPinAt < interval) return;

      if (autoPin.method === "extend") {
        const ext = findExtendButton();
        if (ext) {
          debugLog("autopin:extend", { product: idx });
          clickOnce(ext);
          pinState.lastPinAt = Date.now();
          return;
        }
        debugLog("autopin:extend-missing", "botão +60 s não encontrado — desfixando e fixando de novo");
      }
      debugLog("autopin:repin", { product: idx });
      clickOnce(btn); // Desafixar
      await confirmIfAsked();
      const again = await waitFor(() => {
        const b = productPinButtons()[idx - 1];
        return b && PIN_RE.test(textOf(b)) ? b : null;
      }, 5000);
      await sleep(800);
      if (again) {
        clickOnce(again);
        await confirmIfAsked();
      } else debugLog("autopin:repin-wait", "botão Fixar não voltou em 5 s");
      pinState.lastPinAt = Date.now();
    } catch (e) {
      debugLog("autopin:error", String(e && e.message ? e.message : e));
    } finally {
      pinState.busy = false;
    }
  }
  const autoPinTimer = setInterval(checkAutoPin, 1000);
  shutdownHooks.push(() => clearInterval(autoPinTimer), () => stopWatch());

  // ---------- AUTO-RESPOSTA (Grok) ----------
  // Lê os comentários novos do chat da LIVE, manda as perguntas para o Grok
  // (via background.js, com a descrição do produto) e responde no chat
  // citando o nome e a pergunta da pessoa.
  const AUTOREPLY_DEFAULTS = { enabled: false, mode: "questions", minGapSec: 8, maxChars: 100 };
  let autoReply = { ...AUTOREPLY_DEFAULTS };
  const ar = {
    seen: new WeakSet(),
    primed: false,
    queue: [],
    busy: false,
    lastSentAt: 0,
    sent: [],
    loggedDom: false,
    wasLive: false,
  };
  const SYSTEM_RE =
    /\b(entrou|juntou-se|se juntou|come[çc]ou a seguir|seguiu|compartilhou|curtiu|enviou|joined|followed|shared|liked the live|sent)\b/i;
  const QUESTION_RE =
    /\?|^(quanto|qual|quais|como|onde|quando|quem|porque|por que|tem|teria|serve|funciona|vem|pode|posso|d[áa] pra|da para|faz|aceita|frete|entrega|pre[çc]o|valor|garantia|cabe|precisa|[ée] original|[ée] bom|cad[êe])\b/i;
  const CHAT_INPUT_RE = /digite|diga algo|comente|comentar|escreva|say something|add comment|type/i;

  chrome.storage.local.get({ autoReply: AUTOREPLY_DEFAULTS }).then((d) => {
    autoReply = { ...AUTOREPLY_DEFAULTS, ...(d.autoReply || {}) };
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.autoReply) {
      const was = autoReply.enabled;
      autoReply = { ...AUTOREPLY_DEFAULTS, ...(changes.autoReply.newValue || {}) };
      if (autoReply.enabled && !was) {
        ar.primed = false; // não responde comentários antigos
        debugLog("autoreply:on", { mode: autoReply.mode, minGapSec: autoReply.minGapSec, maxChars: autoReply.maxChars });
      }
      if (!autoReply.enabled && was) {
        ar.queue = [];
        debugLog("autoreply:off");
      }
    }
  });

  function ownsAutoReply() {
    const me = EXT_ID;
    const raw = document.documentElement.getAttribute("data-tlg-autoreply") || "";
    const [owner, ts] = raw.split("|");
    if (owner && owner !== me && Date.now() - Number(ts) < 6000) return false;
    document.documentElement.setAttribute("data-tlg-autoreply", me + "|" + Date.now());
    return true;
  }

  function getChatInput() {
    return [...document.querySelectorAll("textarea, input[type='text'], input:not([type]), [contenteditable='true']")].find(
      (el) => visible(el) && CHAT_INPUT_RE.test((el.getAttribute("placeholder") || "") + " " + (el.getAttribute("aria-label") || ""))
    );
  }

  // Área do chat: sobe a partir do campo de mensagem até achar o bloco do "Chat"
  function getChatRoot() {
    const input = getChatInput();
    let el = input;
    for (let i = 0; el && i < 12; i++, el = el.parentElement) {
      if (/todos os coment[áa]rios|all comments/i.test(textOf(el))) return el;
    }
    return null;
  }

  // Lista de mensagens = o elemento dentro do chat com mais filhos que têm
  // "nome + mensagem" (ignora cabeçalho/abas, que têm um texto só)
  function getMessageList(root) {
    let best = null;
    let bestN = 0;
    for (const el of root.querySelectorAll("div, ul")) {
      const kids = el.children;
      if (!kids.length) continue;
      let n = 0;
      for (const k of kids) if (parseRow(k)) n++;
      if (n > bestN || (n === bestN && n > 0 && best && best.contains(el))) {
        best = el;
        bestN = n;
      }
    }
    return bestN >= 1 ? best : null;
  }

  function leafTexts(el) {
    const out = [];
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = (n.nodeValue || "").replace(/\s+/g, " ").trim();
      if (t) out.push(t);
    }
    return out;
  }

  function parseRow(row) {
    const leaves = leafTexts(row);
    if (leaves.length < 2) return null;
    const name = leaves[0].replace(/[:：]\s*$/, "").trim();
    const text = leaves.slice(1).join(" ").replace(/^[:：]\s*/, "").trim();
    if (!name || !text || name.length > 40) return null;
    return { name, text };
  }

  function sanitizedHtml(el, max = 1500) {
    const clone = el.cloneNode(true);
    clone.querySelectorAll("svg, img, style, script").forEach((n) => n.remove());
    return clone.outerHTML.replace(/\s(style|data-[\w-]+|src|href)="[^"]*"/g, "").slice(0, max);
  }

  function scanChat() {
    if (!autoReply.enabled) return;
    const live = isLiveRunning();
    if (!live) {
      ar.wasLive = false;
      return;
    }
    if (!ownsAutoReply()) return;
    if (!ar.wasLive) {
      ar.wasLive = true;
      ar.primed = false;
      ar.loggedDom = false;
    }
    const root = getChatRoot();
    if (!root) {
      if (!ar.loggedDom) {
        ar.loggedDom = true;
        debugLog("autoreply:no-chat", "campo do chat não encontrado");
      }
      return;
    }
    if (!ar.primed) {
      // ao ligar: tudo que já está no chat conta como visto (não responde o passado)
      root.querySelectorAll("*").forEach((el) => ar.seen.add(el));
    }
    const list = getMessageList(root);
    if (!list) {
      ar.primed = true;
      return;
    }
    const rows = [...list.children];
    if (!ar.loggedDom) {
      ar.loggedDom = true;
      debugLog("autoreply:dom", {
        input: (getChatInput() || {}).placeholder || null,
        rows: rows.length,
        sample: rows.slice(-3).map((r) => ({ parsed: parseRow(r), html: sanitizedHtml(r, 400) })),
      });
    }
    if (!ar.primed) {
      rows.forEach((r) => ar.seen.add(r));
      ar.primed = true;
      debugLog("autoreply:primed", { ignored: rows.length });
      return;
    }
    for (const row of rows) {
      if (ar.seen.has(row)) continue;
      ar.seen.add(row);
      const msg = parseRow(row);
      if (!msg) continue;
      if (ar.sent.some((s) => s === msg.text || msg.text.startsWith(s.slice(0, 30)))) continue; // nossa resposta
      if (SYSTEM_RE.test(msg.text) && !msg.text.includes("?")) continue;
      if (autoReply.mode !== "all" && !QUESTION_RE.test(msg.text)) continue;
      ar.queue.push(msg);
      if (ar.queue.length > 5) ar.queue.shift();
      debugLog("autoreply:queued", msg);
    }
    processReplyQueue();
  }

  function composeReply(name, question, answer, maxChars) {
    const max = Math.max(60, Number(maxChars) || 100);
    let q = question.replace(/\s+/g, " ").trim();
    const qMax = Math.max(15, Math.floor(max * 0.4) - name.length - 6);
    if (q.length > qMax) q = q.slice(0, qMax - 1).trimEnd() + "…";
    const prefix = `@${name} "${q}" `;
    let a = answer.replace(/\s+/g, " ").trim();
    const room = max - prefix.length;
    if (a.length > room) a = a.slice(0, Math.max(10, room - 1)).trimEnd() + "…";
    return prefix + a;
  }

  async function sendChatMessage(text) {
    const input = getChatInput();
    if (!input) return { ok: false, error: "campo do chat não encontrado" };
    if (input.isContentEditable) {
      input.focus();
      document.execCommand("selectAll", false, null);
      document.execCommand("insertText", false, text);
    } else setInputValue(input, text);
    input.focus();
    const key = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
    input.dispatchEvent(new KeyboardEvent("keydown", key));
    input.dispatchEvent(new KeyboardEvent("keypress", key));
    input.dispatchEvent(new KeyboardEvent("keyup", key));
    await sleep(600);
    const still = input.isContentEditable ? textOf(input) : input.value;
    if (still && still.trim()) {
      // Enter não enviou: procura o botão de enviar perto do campo
      let el = input.parentElement;
      let btn = null;
      for (let i = 0; el && i < 4 && !btn; i++, el = el.parentElement) {
        btn = [...el.querySelectorAll("button, [role='button']")].find(
          (b) => visible(b) && !b.disabled && !CHAT_INPUT_RE.test(textOf(b))
        );
      }
      if (btn) {
        clickOnce(btn);
        await sleep(600);
      }
      const after = input.isContentEditable ? textOf(input) : input.value;
      return after && after.trim() ? { ok: false, error: "mensagem não saiu do campo", via: btn ? "button" : "enter" } : { ok: true, via: "button" };
    }
    return { ok: true, via: "enter" };
  }

  async function processReplyQueue() {
    if (ar.busy || !ar.queue.length || !autoReply.enabled) return;
    const gap = Math.max(3, Number(autoReply.minGapSec) || 8) * 1000;
    if (Date.now() - ar.lastSentAt < gap) return;
    ar.busy = true;
    const msg = ar.queue.shift();
    try {
      const t0 = Date.now();
      const r = await chrome.runtime.sendMessage({ type: "TLG_GROK", question: msg.text, name: msg.name });
      if (!r || !r.ok) {
        debugLog("autoreply:grok-error", { error: r && r.error, question: msg.text });
        return;
      }
      const answer = String(r.text || "").trim();
      if (!answer) return;
      if (/^ofensa\b/i.test(answer.replace(/[^\p{L}\s]/gu, "").trim())) {
        debugLog("autoreply:offense-skipped", { name: msg.name, text: msg.text });
        return;
      }
      const reply = composeReply(msg.name, msg.text, answer, autoReply.maxChars);
      const res = await sendChatMessage(reply);
      ar.lastSentAt = Date.now();
      ar.sent.push(reply);
      if (ar.sent.length > 30) ar.sent.shift();
      debugLog("autoreply:sent", { ok: res.ok, via: res.via, error: res.error, ms: Date.now() - t0, model: r.model, reply });
    } catch (e) {
      debugLog("autoreply:error", String(e && e.message ? e.message : e));
    } finally {
      ar.busy = false;
    }
  }

  const autoReplyTimer = setInterval(scanChat, 1500);
  shutdownHooks.push(() => clearInterval(autoReplyTimer));

  // Comando do painel: ping / force hud
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;
    if (msg.type === "TLG_PING") {
      debugLog("msg:PING", {
        url: location.href,
        hudEnabled: settings.hudEnabled,
        hudInDom: !!document.getElementById(HUD_ID),
      });
      sendResponse({
        ok: true,
        url: location.href,
        hudEnabled: settings.hudEnabled,
        hudInDom: !!document.getElementById(HUD_ID),
      });
      return true;
    }
    if (msg.type === "TLG_VIDEO_CHUNK") {
      // decodificação nativa do base64 (Uint8Array.fromBase64 é ~20x mais rápido)
      Promise.resolve()
        .then(() => {
          if (typeof Uint8Array.fromBase64 === "function") return Uint8Array.fromBase64(msg.b64).buffer;
          const bin = atob(msg.b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          return bytes.buffer;
        })
        .then((buf) =>
          camRequest(
            { type: "CHUNK", id: msg.id, index: msg.index, total: msg.total, name: msg.name, mime: msg.mime, fileId: msg.fileId, buf },
            [buf],
            30000
          )
        )
        .then(
        (r) => sendResponse({ ok: !r.error, error: r.error, uploaded: !!r.uploaded }),
        (e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) })
      );
      return true;
    }
    if (msg.type === "TLG_SET_AUDIO" || msg.type === "TLG_LIST_AUDIO" || msg.type === "TLG_LEVELS") {
      camRequest(
        msg.type === "TLG_SET_AUDIO"
          ? { type: "SET_AUDIO", audio: msg.audio }
          : msg.type === "TLG_LEVELS"
            ? { type: "LEVELS" }
            : { type: "LIST_AUDIO" },
        [],
        10000
      ).then(
        (r) => sendResponse({ ok: !r.error, ...r }),
        (e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) })
      );
      return true;
    }
    if (msg.type === "TLG_CAM_STATUS") {
      camRequest({ type: "GET_STATUS" }, [], 3000).then(
        (r) => sendResponse({ ok: true, ...r }),
        () => sendResponse({ ok: false, error: "Página sem a câmera virtual (dê F5 na aba)." })
      );
      return true;
    }
    if (msg.type === "TLG_START_LIVE") {
      debugLog("msg:START_LIVE", { practice: !!msg.practice, hasTitle: !!msg.title });
      startLiveFlow(msg).then(sendResponse, (e) =>
        sendResponse({ ok: false, error: String(e && e.message ? e.message : e) })
      );
      return true;
    }
    if (msg.type === "TLG_FORCE_HUD") {
      settings.hudEnabled = true;
      debugLog("msg:FORCE_HUD");
      updateHud("force");
      sendResponse({ ok: true, hudInDom: !!document.getElementById(HUD_ID) });
      return true;
    }
  });

  async function bootstrap() {
    if (bootstrapped) {
      debugLog("bootstrap:already");
      return;
    }
    bootstrapped = true;
    debugLog("bootstrap:start", {
      href: location.href,
      readyState: document.readyState,
      ua: navigator.userAgent.slice(0, 80),
    });
    await loadAll();
    startWatch();
    setTimeout(() => updateHud("retry-500"), 500);
    setTimeout(() => updateHud("retry-2000"), 2000);
    setTimeout(() => updateHud("retry-5000"), 5000);
    await flushLogs();
    debugLog("bootstrap:done");
  }

  debugLog("script:loaded", {
    href: location.href,
    readyState: document.readyState,
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrap, { once: true });
    debugLog("script:waitDOMContentLoaded");
  } else {
    bootstrap();
  }
  setTimeout(bootstrap, 150);
})();
