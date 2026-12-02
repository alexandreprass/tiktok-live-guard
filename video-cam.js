// TikTok Live Guard — Câmera virtual com vídeo em loop
// Roda no "MAIN world" da página (antes do site carregar) para que, quando o
// TikTok pedir a câmera/microfone (getUserMedia), ele receba o vídeo escolhido.
(() => {
  "use strict";
  if (window.__tlgVideoCam) return;
  window.__tlgVideoCam = true;

  const md = navigator.mediaDevices;
  if (!md || !md.getUserMedia) return;

  const FAKE_VIDEO_ID = "tlg-video-cam";
  const FAKE_AUDIO_ID = "tlg-video-mic";
  const FAKE_GROUP_ID = "tlg-video";
  const PANEL_ID = "tlg-video-panel";

  const origGetUserMedia = md.getUserMedia.bind(md);
  const origEnumerate = md.enumerateDevices.bind(md);

  /** @type {{ video: HTMLVideoElement|null, videoTrack: MediaStreamTrack|null, audioTrack: MediaStreamTrack|null, audioCtx: AudioContext|null, url: string|null, name: string }} */
  const state = {
    video: null,
    videoTrack: null,
    audioTrack: null,
    audioCtx: null,
    url: null,
    name: "",
  };

  const isArmed = () => !!(state.videoTrack && state.videoTrack.readyState === "live");

  function post(type, data) {
    window.postMessage({ __tlgFromCam: true, type, ...data }, "*");
  }

  // ---------- getUserMedia / enumerateDevices ----------
  md.getUserMedia = async function (constraints) {
    if (!isArmed() || !constraints) return origGetUserMedia(constraints);
    const wantVideo = !!constraints.video;
    const wantAudio = !!constraints.audio;
    if (!wantVideo && !wantAudio) return origGetUserMedia(constraints);

    const tracks = [];
    if (wantVideo) tracks.push(state.videoTrack.clone());
    if (wantAudio) {
      if (state.audioTrack) tracks.push(state.audioTrack.clone());
      else {
        // vídeo sem áudio: usa o microfone real só para a parte de áudio
        try {
          const mic = await origGetUserMedia({ audio: constraints.audio });
          mic.getAudioTracks().forEach((t) => tracks.push(t));
        } catch (_) {}
      }
    }
    post("TLG_CAM_USED", { video: wantVideo, audio: wantAudio });
    return new MediaStream(tracks);
  };

  md.enumerateDevices = async function () {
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
    const extra = [fake(FAKE_VIDEO_ID, "videoinput", "Live Guard – Vídeo em loop")];
    if (state.audioTrack) extra.push(fake(FAKE_AUDIO_ID, "audioinput", "Live Guard – Áudio do vídeo"));
    return [...extra, ...list];
  };

  // ---------- captura da imagem ----------
  // 1) tenta video.captureStream() — a faixa de vídeo às vezes chega alguns ms depois
  // 2) se não vier, desenha o vídeo num <canvas> e captura o canvas
  async function captureVideoTrack(video) {
    if (typeof video.captureStream === "function") {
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
        if (track) return track;
      } catch (_) {}
    }
    return canvasTrack(video);
  }

  let canvasTimer = null;
  function canvasTrack(video) {
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext("2d");
    if (!ctx || typeof canvas.captureStream !== "function") return null;
    const draw = () => {
      if (video.readyState >= 2) {
        if (canvas.width !== video.videoWidth && video.videoWidth) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      }
    };
    draw();
    if (canvasTimer) clearInterval(canvasTimer);
    canvasTimer = setInterval(draw, 1000 / 30);
    return canvas.captureStream(30).getVideoTracks()[0] || null;
  }

  // ---------- carregar o vídeo ----------
  function disarm() {
    if (state.video) {
      state.video.pause();
      state.video.removeAttribute("src");
      state.video.remove();
    }
    if (state.url) URL.revokeObjectURL(state.url);
    if (state.audioCtx) state.audioCtx.close().catch(() => {});
    if (canvasTimer) {
      clearInterval(canvasTimer);
      canvasTimer = null;
    }
    state.video = state.videoTrack = state.audioTrack = state.audioCtx = state.url = null;
    state.name = "";
    try {
      md.dispatchEvent(new Event("devicechange"));
    } catch (_) {}
    post("TLG_CAM_STATUS", { armed: false });
  }

  async function arm(file) {
    disarm();
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.src = url;
    video.loop = true;
    video.playsInline = true;
    video.preload = "auto";
    // fica na página (fora da tela) para o Chrome não pausar a decodificação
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

    await new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve;
      video.onerror = () =>
        reject(
          new Error(
            /\.mov$/i.test(file.name)
              ? "Este .mov usa um codec que o Chrome não abre (HEVC/ProRes). Converta para MP4 H.264."
              : "Formato de vídeo não suportado pelo Chrome (use MP4 H.264, MOV H.264 ou WebM)."
          )
        );
    });

    // Áudio: passa pelo WebAudio para ir só para a live, sem tocar no seu alto-falante
    let audioTrack = null;
    let audioCtx = null;
    try {
      audioCtx = new AudioContext();
      const src = audioCtx.createMediaElementSource(video);
      const dest = audioCtx.createMediaStreamDestination();
      src.connect(dest);
      audioTrack = dest.stream.getAudioTracks()[0] || null;
      if (audioCtx.state === "suspended") await audioCtx.resume();
    } catch (_) {
      audioTrack = null;
    }

    await video.play();
    const videoTrack = await captureVideoTrack(video);
    if (!videoTrack) throw new Error("Não foi possível capturar o vídeo (o Chrome não entregou a imagem).");

    // vídeo sem som vira áudio em silêncio (o microfone real não é usado)
    Object.assign(state, {
      video,
      videoTrack,
      audioTrack,
      audioCtx,
      url,
      name: file.name,
    });

    // se o vídeo travar por algum motivo, volta a tocar
    video.addEventListener("pause", () => {
      if (state.video === video) video.play().catch(() => {});
    });

    try {
      md.dispatchEvent(new Event("devicechange"));
    } catch (_) {}
    post("TLG_CAM_STATUS", { armed: true, name: file.name });
  }

  // ---------- painel na página ----------
  function showPanel() {
    let panel = document.getElementById(PANEL_ID);
    if (panel) {
      panel.style.display = "block";
      refreshPanel();
      return;
    }
    panel = document.createElement("div");
    panel.id = PANEL_ID;
    panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <strong style="font-size:14px">🎬 Live com Vídeo</strong>
        <button data-act="close" style="all:unset;cursor:pointer;font-size:16px;padding:0 4px">✕</button>
      </div>
      <video data-el="preview" muted playsinline style="width:100%;border-radius:8px;background:#000;display:none;margin-bottom:8px"></video>
      <div data-el="status" style="font-size:12px;opacity:.85;margin-bottom:10px">Nenhum vídeo carregado.</div>
      <label style="display:block;text-align:center;background:#fe2c55;color:#fff;border-radius:8px;padding:8px;cursor:pointer;font-weight:600">
        Escolher vídeo do PC
        <input data-el="file" type="file" accept="video/mp4,video/webm,video/quicktime,.mov,.mp4,.webm,.m4v,video/*" style="display:none" />
      </label>
      <button data-act="remove" style="width:100%;margin-top:6px;padding:7px;border-radius:8px;border:1px solid #555;background:transparent;color:#fff;cursor:pointer;display:none">Remover vídeo (voltar à câmera real)</button>
      <div style="font-size:11px;opacity:.7;margin-top:10px;line-height:1.4">
        Depois de carregar, inicie a LIVE normalmente nesta página e escolha a câmera
        <b>“Live Guard – Vídeo em loop”</b>. Se a câmera já estava ligada, desligue e ligue de novo (ou troque a câmera) para o vídeo entrar.
        Recarregar a página remove o vídeo.
      </div>`;
    Object.assign(panel.style, {
      position: "fixed",
      right: "16px",
      bottom: "16px",
      width: "280px",
      zIndex: "2147483647",
      background: "#16181d",
      color: "#fff",
      font: "13px system-ui, sans-serif",
      padding: "12px",
      borderRadius: "12px",
      boxShadow: "0 8px 30px rgba(0,0,0,.45)",
    });
    document.documentElement.appendChild(panel);

    panel.querySelector('[data-act="close"]').onclick = () => (panel.style.display = "none");
    panel.querySelector('[data-act="remove"]').onclick = () => {
      disarm();
      refreshPanel();
    };
    panel.querySelector('[data-el="file"]').onchange = async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      setPanelStatus("Carregando " + file.name + "…");
      try {
        await arm(file);
      } catch (err) {
        setPanelStatus("Erro: " + (err && err.message ? err.message : err));
        post("TLG_CAM_STATUS", { armed: false, error: String(err && err.message ? err.message : err) });
        return;
      }
      refreshPanel();
    };
    refreshPanel();
  }

  function setPanelStatus(text) {
    const el = document.querySelector(`#${PANEL_ID} [data-el="status"]`);
    if (el) el.textContent = text;
  }

  function refreshPanel() {
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    const preview = panel.querySelector('[data-el="preview"]');
    const removeBtn = panel.querySelector('[data-act="remove"]');
    if (isArmed()) {
      setPanelStatus("✅ Pronto: " + state.name + " (em loop" + (state.audioTrack ? ", com áudio" : ", sem áudio") + ")");
      preview.srcObject = new MediaStream([state.videoTrack.clone()]);
      preview.style.display = "block";
      preview.play().catch(() => {});
      removeBtn.style.display = "block";
    } else {
      setPanelStatus("Nenhum vídeo carregado.");
      if (preview.srcObject) preview.srcObject.getTracks().forEach((t) => t.stop());
      preview.srcObject = null;
      preview.style.display = "none";
      removeBtn.style.display = "none";
    }
  }

  // ---------- comandos vindos do content.js ----------
  window.addEventListener("message", (ev) => {
    if (ev.source !== window || !ev.data || ev.data.__tlgToCam !== true) return;
    if (ev.data.type === "SHOW_PANEL") {
      const open = () => showPanel();
      if (document.body) open();
      else document.addEventListener("DOMContentLoaded", open, { once: true });
    } else if (ev.data.type === "GET_STATUS") {
      post("TLG_CAM_STATUS", { armed: isArmed(), name: state.name });
    }
  });
})();
