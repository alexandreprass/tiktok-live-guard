// TikTok Live Guard — Câmera virtual com vídeo em loop + mixer de áudio
// Roda no "MAIN world" da página (antes do site carregar). Quando o TikTok pede
// a câmera/microfone "Live Guard – …", entrega o vídeo em loop e o áudio mixado
// (som do vídeo + fonte secundária opcional, cada um com volume).
(() => {
  "use strict";
  if (window.__tlgVideoCam) return;
  window.__tlgVideoCam = true;

  const md = navigator.mediaDevices;
  if (!md || !md.getUserMedia) return;

  const FAKE_VIDEO_ID = "tlg-video-cam";
  const FAKE_AUDIO_ID = "tlg-video-mic";
  const FAKE_GROUP_ID = "tlg-video";
  const VIDEO_LABEL = "Live Guard – Vídeo em loop";
  const AUDIO_LABEL = "Live Guard – Áudio do vídeo";

  // Troca no protótipo (MediaDevices.prototype), não só na instância.
  const P = window.MediaDevices && MediaDevices.prototype;
  const nativeGUM = (P && P.getUserMedia) || md.getUserMedia;
  const nativeEnum = (P && P.enumerateDevices) || md.enumerateDevices;
  const origGetUserMedia = (c) => nativeGUM.call(md, c);
  const origEnumerate = () => nativeEnum.call(md);

  const state = {
    video: null,
    videoTrack: null, // trilha base (nunca é entregue direto ao TikTok)
    audioTrack: null, // saída do mixer
    url: null,
    name: "",
    fileId: "",
    muted: false, // Chrome bloqueou o som (sem clique na página)
  };

  // ---------- mixer de áudio ----------
  const audio = {
    ctx: null,
    dest: null,
    videoNode: null,
    videoGain: null,
    secStream: null,
    secNode: null,
    secGain: null,
    secDeviceId: "",
    settings: { videoMuted: false, videoVolume: 1, secDeviceId: "", secVolume: 1 },
    secError: "",
  };

  let upload = null;
  let watchdog = null;
  let storedBlob = null;
  let storedName = "";
  let storedId = "";

  // ---------- vídeo guardado na própria aba (IndexedDB do site) ----------
  // Depois do primeiro envio o vídeo fica salvo aqui: nos próximos COMEÇAR
  // (mesmo após F5) ele carrega na hora, sem enviar de novo.
  function pageDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("tlg-live-guard-video", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("files");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function pageDbGet() {
    const db = await pageDb();
    try {
      return await new Promise((resolve, reject) => {
        const req = db.transaction("files").objectStore("files").get("current");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  }
  async function pageDbPut(value) {
    const db = await pageDb();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction("files", "readwrite");
        tx.objectStore("files").put(value, "current");
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }
  const restored = pageDbGet()
    .then((v) => {
      if (v && v.blob && !storedBlob) {
        storedBlob = v.blob;
        storedName = v.name || "video";
        storedId = v.fileId || "";
      }
    })
    .catch(() => {});

  const isArmed = () => !!(state.videoTrack && state.videoTrack.readyState === "live");

  function post(type, data) {
    window.postMessage({ __tlgFromCam: true, type, ...data }, "*");
  }
  function status(extra) {
    post("TLG_CAM_STATUS", {
      armed: isArmed(),
      name: state.name || storedName,
      fileId: storedId,
      hasVideo: !!storedBlob,
      muted: state.muted,
      audioSuspended: !!(audio.ctx && audio.ctx.state !== "running"),
      secError: audio.secError,
      ...extra,
    });
  }

  // ---------- trilhas entregues ao TikTok ----------
  // O TikTok chama stop() nas trilhas da pré-visualização ao clicar em Iniciar.
  // No Chrome, isso derrubava a captura original do vídeo e a LIVE ficava preta.
  // Por isso o stop() das trilhas entregues não faz nada (não desliga nem a
  // própria trilha, caso o TikTok a reaproveite na LIVE).
  function safeClone(base) {
    const t = base.clone();
    Object.defineProperty(t, "stop", { configurable: true, value() {} });
    return t;
  }

  async function ensureVideoTrack() {
    if (state.videoTrack && state.videoTrack.readyState === "live") return state.videoTrack;
    if (!state.video) return null;
    state.videoTrack = await captureVideoTrack(state.video);
    return state.videoTrack;
  }

  // Pedido sem deviceId ou com o deviceId falso → entrega o vídeo.
  // Pedido de outro aparelho (câmera/microfone real) → aparelho real.
  function wantsFake(c, fakeId) {
    if (!c) return false;
    if (c === true) return true;
    const d = c.deviceId;
    if (d === undefined || d === null) return true;
    const pick = (v) => (Array.isArray(v) ? v : [v]);
    const ids = typeof d === "object" && !Array.isArray(d) ? pick(d.exact ?? d.ideal) : pick(d);
    if (!ids.length || ids[0] === undefined) return true;
    return ids.includes(fakeId);
  }

  const fakeGetUserMedia = async function (constraints) {
    if (!isArmed() || !constraints) return origGetUserMedia(constraints);
    const fakeV = !!constraints.video && wantsFake(constraints.video, FAKE_VIDEO_ID);
    const fakeA = !!constraints.audio && !!state.audioTrack && wantsFake(constraints.audio, FAKE_AUDIO_ID);
    if (!fakeV && !fakeA) return origGetUserMedia(constraints);

    const tracks = [];
    if (fakeV) {
      const base = await ensureVideoTrack();
      if (base) tracks.push(safeClone(base));
    }
    if (fakeA) tracks.push(safeClone(state.audioTrack));
    const realV = !!constraints.video && !fakeV;
    const realA = !!constraints.audio && !fakeA;
    if (realV || realA) {
      try {
        const real = await origGetUserMedia({
          video: realV ? constraints.video : false,
          audio: realA ? constraints.audio : false,
        });
        real.getTracks().forEach((t) => tracks.push(t));
      } catch (_) {}
    }
    if (audio.ctx && audio.ctx.state === "suspended") audio.ctx.resume().catch(() => {});
    post("TLG_CAM_USED", { video: fakeV, audio: fakeA });
    return new MediaStream(tracks);
  };

  const fakeEnumerate = async function () {
    const list = await origEnumerate();
    if (!isArmed()) return list;
    const fake = (deviceId, kind, label) => ({
      deviceId,
      kind,
      label,
      groupId: FAKE_GROUP_ID,
      toJSON() {
        return { deviceId, kind, label, groupId: FAKE_GROUP_ID };
      },
    });
    const extra = [fake(FAKE_VIDEO_ID, "videoinput", VIDEO_LABEL)];
    if (state.audioTrack) extra.push(fake(FAKE_AUDIO_ID, "audioinput", AUDIO_LABEL));
    return [...extra, ...list];
  };

  for (const [name, fn] of [
    ["getUserMedia", fakeGetUserMedia],
    ["enumerateDevices", fakeEnumerate],
  ]) {
    if (P) {
      Object.defineProperty(P, name, { value: fn, writable: true, configurable: true });
      if (Object.prototype.hasOwnProperty.call(md, name)) delete md[name];
    } else {
      md[name] = fn;
    }
  }

  // ---------- captura da imagem ----------
  // O vídeo é desenhado num canvas 1080x1920 (o tamanho que o TikTok pede).
  // Assim os quadros saem sempre em formato padrão (RGBA) — vídeos pesados
  // decodificados pela placa de vídeo davam quadros que a transmissão do
  // TikTok não conseguia codificar (LIVE preta) — e vídeo 4K fica mais leve.
  const OUT_W = 1080;
  const OUT_H = 1920;
  let ticker = null;

  // Relógio do canvas: a cada quadro novo do vídeo (requestVideoFrameCallback)
  // + setInterval de reserva. (Worker não serve: o CSP do TikTok bloqueia e o
  // canvas ficava parado no 1º quadro — imagem congelada.)
  function startTicker(fn, video) {
    stopTicker();
    let alive = true;
    const id = setInterval(fn, 1000 / 30);
    const onFrame = () => {
      if (!alive) return;
      fn();
      video.requestVideoFrameCallback(onFrame);
    };
    if (video && typeof video.requestVideoFrameCallback === "function") video.requestVideoFrameCallback(onFrame);
    ticker = {
      stop: () => {
        alive = false;
        clearInterval(id);
      },
    };
  }
  function stopTicker() {
    if (ticker) ticker.stop();
    ticker = null;
  }

  // Vídeo de até 1080x1920: a imagem sai direto do <video> (captureStream) —
  // não depende de relógio e continua andando com a aba em segundo plano.
  // Maior que isso (ex.: 4K): passa pelo canvas 1080x1920 para ficar leve.
  async function captureVideoTrack(video) {
    const small = video.videoWidth * video.videoHeight <= OUT_W * OUT_H;
    if (small && typeof video.captureStream === "function") {
      try {
        const stream = video.captureStream();
        let track = stream.getVideoTracks()[0];
        if (!track) {
          track = await new Promise((resolve) => {
            const t = setTimeout(() => resolve(null), 3000);
            stream.addEventListener("addtrack", (e) => {
              if (e.track && e.track.kind === "video") {
                clearTimeout(t);
                resolve(e.track);
              }
            });
          });
        }
        if (track) {
          outCanvas = null;
          return track;
        }
      } catch (_) {}
    }
    return canvasCapture(video);
  }

  function canvasCapture(video) {
    const canvas = document.createElement("canvas");
    canvas.width = OUT_W;
    canvas.height = OUT_H;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx || typeof canvas.captureStream !== "function") return null;
    ctx.fillStyle = "#000";
    const draw = () => {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (video.readyState < 2 || !vw || !vh) return;
      // "contain": mostra o vídeo inteiro; sobra preta se não for vertical
      const scale = Math.min(OUT_W / vw, OUT_H / vh);
      const dw = Math.round(vw * scale);
      const dh = Math.round(vh * scale);
      ctx.fillRect(0, 0, OUT_W, OUT_H);
      ctx.drawImage(video, Math.round((OUT_W - dw) / 2), Math.round((OUT_H - dh) / 2), dw, dh);
    };
    draw();
    startTicker(draw, video);
    outCanvas = canvas;
    return canvas.captureStream(30).getVideoTracks()[0] || null;
  }

  // Vídeo HEVC/H.265 (padrão do iPhone) às vezes toca no Chrome mas a imagem
  // sai 100% preta quando é copiada → a LIVE ficaria preta. Detecta isso.
  let outCanvas = null;
  function canvasIsAllBlack() {
    if (!outCanvas) return false;
    const c = document.createElement("canvas");
    c.width = 54;
    c.height = 96;
    const x = c.getContext("2d");
    x.drawImage(outCanvas, 0, 0, 54, 96);
    const d = x.getImageData(0, 0, 54, 96).data;
    for (let i = 0; i < d.length; i += 4) if (d[i] || d[i + 1] || d[i + 2]) return false;
    return true;
  }
  async function checkNotBlack(video) {
    const t0 = video.currentTime;
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (!canvasIsAllBlack()) return true;
    }
    // só acusa se o vídeo estava andando (tocando) e mesmo assim tudo preto
    return video.currentTime === t0;
  }

  // ---------- áudio ----------
  function applyGains() {
    const s = audio.settings;
    if (audio.videoGain) audio.videoGain.gain.value = s.videoMuted ? 0 : Math.max(0, Math.min(2, Number(s.videoVolume) || 0));
    if (audio.secGain) audio.secGain.gain.value = Math.max(0, Math.min(2, Number(s.secVolume) || 0));
  }

  function stopSecondary() {
    if (audio.secNode) {
      try {
        audio.secNode.disconnect();
      } catch (_) {}
    }
    // a captura do som do PC (sysStream) só para quando o usuário troca de fonte
    if (audio.secStream && audio.secStream !== sys.stream) audio.secStream.getTracks().forEach((t) => t.stop());
    audio.secNode = audio.secStream = null;
    audio.secDeviceId = "";
  }

  // ---------- som do PC (captura do sistema) ----------
  // O Chrome só captura o som do sistema pelo compartilhamento de tela
  // (getDisplayMedia), e isso exige um clique do usuário NA PÁGINA. Por isso
  // aparece um botão na aba do TikTok; o usuário escolhe "Tela inteira" e
  // marca "Compartilhar áudio do sistema". Só o áudio é usado.
  const SYS_ID = "__system__";
  const SYS_BTN_ID = "tlg-sys-audio-btn";
  const sys = { stream: null, error: "", asking: false };
  const sysAlive = () => !!(sys.stream && sys.stream.getAudioTracks().some((t) => t.readyState === "live"));

  function hideSysButton() {
    const b = document.getElementById(SYS_BTN_ID);
    if (b) b.remove();
  }
  function showSysButton(text) {
    const mount = () => {
      let b = document.getElementById(SYS_BTN_ID);
      if (!b) {
        b = document.createElement("button");
        b.id = SYS_BTN_ID;
        b.type = "button";
        Object.assign(b.style, {
          position: "fixed",
          left: "16px",
          bottom: "16px",
          zIndex: "2147483647",
          background: "linear-gradient(135deg,#fe2c55,#ff5a7a)",
          color: "#fff",
          border: "none",
          borderRadius: "12px",
          padding: "12px 16px",
          font: "600 14px system-ui,sans-serif",
          boxShadow: "0 8px 24px rgba(0,0,0,.35)",
          cursor: "pointer",
          maxWidth: "320px",
          textAlign: "left",
          lineHeight: "1.35",
        });
        b.addEventListener("click", startSystemCapture);
        document.documentElement.appendChild(b);
      }
      b.innerHTML =
        text ||
        "🎵 <b>Live Guard:</b> clique aqui para capturar o som do PC<br><span style='font-weight:400;font-size:12px'>Escolha <b>Tela inteira</b> e marque <b>Compartilhar áudio do sistema</b></span>";
    };
    if (document.body) mount();
    else document.addEventListener("DOMContentLoaded", mount, { once: true });
  }

  async function startSystemCapture() {
    if (sys.asking) return;
    sys.asking = true;
    sys.error = "";
    try {
      const s = await md.getDisplayMedia({
        video: true,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
        systemAudio: "include",
        selfBrowserSurface: "exclude",
        surfaceSwitching: "exclude",
        monitorTypeSurfaces: "include",
      });
      const at = s.getAudioTracks()[0];
      if (!at) {
        s.getTracks().forEach((t) => t.stop());
        throw new Error("Nenhum áudio foi compartilhado. Escolha “Tela inteira” e marque “Compartilhar áudio do sistema”.");
      }
      // só o som interessa: desliga a imagem da tela
      s.getVideoTracks().forEach((t) => t.stop());
      sys.stream = new MediaStream([at]);
      at.addEventListener("ended", () => {
        if (sys.stream && sys.stream.getAudioTracks()[0] === at) {
          sys.stream = null;
          if (audio.secStream && audio.secStream.getAudioTracks()[0] === at) stopSecondary();
          sys.error = "A captura do som do PC foi encerrada.";
          post("TLG_CAM_SYS", { event: "ended" });
          if ((audio.settings.secDeviceId || "") === SYS_ID) showSysButton();
        }
      });
      hideSysButton();
      post("TLG_CAM_SYS", { event: "started", label: at.label });
      await applySecondary();
    } catch (err) {
      sys.error = err && err.name === "NotAllowedError" ? "Compartilhamento cancelado." : String(err && err.message ? err.message : err);
      post("TLG_CAM_SYS", { event: "error", error: sys.error });
      showSysButton(
        "🎵 <b>Live Guard:</b> " +
          sys.error +
          "<br><span style='font-weight:400;font-size:12px'>Clique para tentar de novo — <b>Tela inteira</b> + <b>Compartilhar áudio do sistema</b></span>"
      );
    } finally {
      sys.asking = false;
    }
  }

  function stopSystemCapture() {
    if (sys.stream) sys.stream.getTracks().forEach((t) => t.stop());
    sys.stream = null;
    hideSysButton();
  }

  async function applySecondary() {
    const want = audio.settings.secDeviceId || "";
    if (want !== SYS_ID && (sys.stream || document.getElementById(SYS_BTN_ID))) {
      if (audio.secDeviceId === SYS_ID) stopSecondary();
      stopSystemCapture();
    }
    if (want === SYS_ID) {
      if (!sysAlive()) {
        if (audio.secDeviceId === SYS_ID) stopSecondary();
        showSysButton();
        return;
      }
      if (!audio.ctx || (audio.secDeviceId === SYS_ID && audio.secNode)) return;
      stopSecondary();
      audio.secError = "";
      audio.secStream = sys.stream;
      audio.secNode = audio.ctx.createMediaStreamSource(sys.stream);
      audio.secNode.connect(audio.secGain);
      audio.secDeviceId = SYS_ID;
      return;
    }
    if (!audio.ctx || want === audio.secDeviceId) return;
    stopSecondary();
    audio.secError = "";
    if (!want) return;
    try {
      const s = await origGetUserMedia({
        audio: {
          deviceId: { exact: want },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      audio.secStream = s;
      audio.secNode = audio.ctx.createMediaStreamSource(s);
      audio.secNode.connect(audio.secGain);
      audio.secDeviceId = want;
    } catch (err) {
      audio.secError = "Fonte secundária: " + (err && err.message ? err.message : err);
    }
  }

  async function setupAudio(video) {
    audio.ctx = new AudioContext();
    audio.dest = audio.ctx.createMediaStreamDestination();
    audio.videoGain = audio.ctx.createGain();
    audio.secGain = audio.ctx.createGain();
    audio.videoGain.connect(audio.dest);
    audio.secGain.connect(audio.dest);
    audio.videoNode = audio.ctx.createMediaElementSource(video);
    audio.videoNode.connect(audio.videoGain);
    applyGains();
    await tryResumeAudio();
    await applySecondary();
    return audio.dest.stream.getAudioTracks()[0] || null;
  }

  // Sem nenhum clique na página, o Chrome deixa resume() pendente para sempre.
  // Então espera no máximo 400 ms; o som é liberado no primeiro clique na aba.
  function tryResumeAudio() {
    if (!audio.ctx || audio.ctx.state !== "suspended") return Promise.resolve();
    return Promise.race([audio.ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 400))]);
  }
  const unlockAudio = () => {
    if (audio.ctx && audio.ctx.state === "suspended") audio.ctx.resume().catch(() => {});
    if (state.video && state.muted) {
      state.video.muted = false;
      state.muted = false;
      state.video.play().catch(() => {
        state.video.muted = true;
        state.muted = true;
      });
    }
  };
  window.addEventListener("pointerdown", unlockAudio, true);
  window.addEventListener("keydown", unlockAudio, true);

  // Medidores de nível (depois do volume) para o painel mostrar se há sinal
  const meterBuf = new Float32Array(1024);
  function meterOf(node) {
    if (!audio.ctx || !node) return null;
    if (!node.__an) {
      node.__an = audio.ctx.createAnalyser();
      node.__an.fftSize = 1024;
      node.connect(node.__an);
    }
    node.__an.getFloatTimeDomainData(meterBuf);
    let peak = 0;
    for (const x of meterBuf) peak = Math.max(peak, Math.abs(x));
    return Math.round(peak * 1000) / 1000;
  }
  function levels() {
    return {
      ctx: audio.ctx ? audio.ctx.state : "none",
      video: meterOf(audio.videoGain),
      sec: audio.secNode ? meterOf(audio.secGain) : null,
      secActive: !!audio.secNode,
      secError: audio.secError || ((audio.settings.secDeviceId || "") === SYS_ID ? sys.error : ""),
      sysNeedsClick: (audio.settings.secDeviceId || "") === SYS_ID && !sysAlive(),
      secTrack: audio.secStream ? audio.secStream.getAudioTracks().map((t) => t.label + ":" + t.readyState + (t.muted ? ":muted" : ""))[0] : "",
    };
  }

  function teardownAudio() {
    stopSecondary();
    if (audio.ctx) audio.ctx.close().catch(() => {});
    audio.ctx = audio.dest = audio.videoNode = audio.videoGain = audio.secGain = null;
  }

  async function listAudioInputs() {
    let list = await origEnumerate();
    // sem permissão de microfone os nomes vêm vazios → pede uma vez
    if (list.some((d) => d.kind === "audioinput" && !d.label)) {
      try {
        const s = await origGetUserMedia({ audio: true });
        s.getTracks().forEach((t) => t.stop());
        list = await origEnumerate();
      } catch (_) {}
    }
    return list
      .filter((d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications")
      .map((d) => ({ id: d.deviceId, label: d.label || "Entrada sem nome" }));
  }

  // ---------- ligar / desligar ----------
  function disarm() {
    if (state.video) {
      state.video.pause();
      state.video.removeAttribute("src");
      state.video.remove();
    }
    if (state.url) URL.revokeObjectURL(state.url);
    teardownAudio();
    stopTicker();
    clearInterval(watchdog);
    Object.assign(state, { video: null, videoTrack: null, audioTrack: null, url: null, name: "", fileId: "", muted: false });
    try {
      md.dispatchEvent(new Event("devicechange"));
    } catch (_) {}
  }

  async function arm(blob, name, fileId) {
    disarm();
    const url = URL.createObjectURL(blob);
    const video = document.createElement("video");
    video.src = url;
    video.loop = true;
    video.playsInline = true;
    video.preload = "auto";
    Object.assign(video.style, {
      position: "fixed",
      left: "-10000px",
      top: "0",
      width: "320px",
      height: "180px",
      opacity: "0",
      pointerEvents: "none",
    });
    document.documentElement.appendChild(video);

    try {
      await new Promise((resolve, reject) => {
        video.onloadedmetadata = resolve;
        video.onerror = () =>
          reject(
            new Error(
              /\.mov$/i.test(name)
                ? "Este .mov usa um codec que o Chrome não abre (HEVC/ProRes). Converta para MP4 H.264."
                : "Formato de vídeo não suportado pelo Chrome (use MP4 H.264, MOV H.264 ou WebM)."
            )
          );
      });

      // HEVC/H.265 (padrão do iPhone) sem suporte: o Chrome toca só o áudio e
      // a imagem fica 0x0 → LIVE com som e tela preta. Bloqueia com aviso claro.
      if (!video.videoWidth || !video.videoHeight) {
        throw new Error(
          "O Chrome não consegue mostrar a imagem deste vídeo (provavelmente HEVC/H.265, padrão do iPhone) — só o som. " +
            "Converta para MP4 H.264 e escolha o arquivo convertido."
        );
      }

      let audioTrack = null;
      try {
        audioTrack = await setupAudio(video);
      } catch (_) {
        audioTrack = null;
      }

      let muted = false;
      try {
        await video.play();
      } catch (_) {
        muted = true;
        video.muted = true;
        await video.play();
      }

      const videoTrack = await captureVideoTrack(video);
      if (!videoTrack) throw new Error("Não foi possível capturar o vídeo (o Chrome não entregou a imagem).");
      if (!(await checkNotBlack(video))) {
        stopTicker();
        throw new Error(
          "A imagem deste vídeo sai preta no Chrome (geralmente vídeo HEVC/H.265, padrão do iPhone). " +
            "Converta para MP4 H.264 e escolha o arquivo convertido."
        );
      }

      Object.assign(state, { video, videoTrack, audioTrack, url, name, fileId, muted });
      video.addEventListener("pause", () => {
        if (state.video === video) video.play().catch(() => {});
      });
      // vigia: se o vídeo parar de andar (pausado ou travado), dá play de novo
      let lastT = -1;
      let stuck = 0;
      clearInterval(watchdog);
      watchdog = setInterval(() => {
        if (state.video !== video) return clearInterval(watchdog);
        const t = video.currentTime;
        if (video.paused || t === lastT) {
          stuck++;
          video.play().catch(() => {
            video.muted = true;
            state.muted = true;
            video.play().catch(() => {});
          });
          if (stuck >= 2) video.currentTime = (t + 0.05) % (video.duration || Infinity);
          post("TLG_CAM_STALL", { t: Math.round(t * 10) / 10, paused: video.paused, stuck });
        } else stuck = 0;
        lastT = t;
      }, 2000);
      try {
        md.dispatchEvent(new Event("devicechange"));
      } catch (_) {}
    } catch (err) {
      video.remove();
      URL.revokeObjectURL(url);
      teardownAudio();
      throw err;
    }
  }

  // ---------- mensagens ----------
  window.addEventListener("message", async (ev) => {
    const msg = ev.data;
    if (!msg || ev.source !== window || msg.__tlgToCam !== true) return;
    try {
      await restored;
      if (msg.type === "CHUNK") {
        if (!upload || upload.id !== msg.id) {
          upload = { id: msg.id, total: msg.total, parts: new Array(msg.total), received: 0, name: msg.name, mime: msg.mime, fileId: msg.fileId };
        }
        if (!upload.parts[msg.index]) upload.received++;
        upload.parts[msg.index] = msg.buf;
        if (upload.received === upload.total) {
          storedBlob = new Blob(upload.parts, { type: upload.mime || "video/mp4" });
          storedName = upload.name;
          storedId = upload.fileId || "";
          upload = null;
          status({ reply: msg.reqId, uploaded: true });
          // guarda na aba para não precisar enviar de novo (em segundo plano)
          pageDbPut({ blob: storedBlob, name: storedName, fileId: storedId, savedAt: Date.now() }).catch(() => {});
        } else {
          post("TLG_CAM_ACK", { reply: msg.reqId, index: msg.index });
        }
      } else if (msg.type === "ARM") {
        if (msg.audio) audio.settings = { ...audio.settings, ...msg.audio };
        if (!storedBlob) return status({ reply: msg.reqId, error: "Nenhum vídeo enviado para a página." });
        if (!isArmed() || state.fileId !== storedId) await arm(storedBlob, storedName, storedId);
        else {
          applyGains();
          await applySecondary();
        }
        status({ reply: msg.reqId });
      } else if (msg.type === "SET_AUDIO") {
        audio.settings = { ...audio.settings, ...(msg.audio || {}) };
        applyGains();
        await applySecondary();
        await tryResumeAudio();
        status({ reply: msg.reqId });
      } else if (msg.type === "LEVELS") {
        status({ reply: msg.reqId, levels: levels() });
      } else if (msg.type === "LIST_AUDIO") {
        const devices = await listAudioInputs();
        status({ reply: msg.reqId, devices });
      } else if (msg.type === "DISARM") {
        disarm();
        status({ reply: msg.reqId });
      } else if (msg.type === "GET_STATUS") {
        status({ reply: msg.reqId });
      }
    } catch (err) {
      status({ reply: msg.reqId, error: String(err && err.message ? err.message : err) });
    }
  });
})();
