// TikTok Live Guard — Câmera virtual com vídeo em loop
// Roda no "MAIN world" da página (antes do site carregar). Quando o TikTok pede
// a câmera/microfone escolhidos como "Live Guard – …", entrega o vídeo em loop.
// O vídeo chega em pedaços vindos do painel da extensão (via content.js).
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

  // Troca no protótipo (MediaDevices.prototype), não só em navigator.mediaDevices:
  // a biblioteca de transmissão do TikTok pede a câmera de novo ao clicar em
  // Iniciar e, se só a instância fosse trocada, ela pegaria a câmera real.
  const P = window.MediaDevices && MediaDevices.prototype;
  const nativeGUM = (P && P.getUserMedia) || md.getUserMedia;
  const nativeEnum = (P && P.enumerateDevices) || md.enumerateDevices;
  const origGetUserMedia = (c) => nativeGUM.call(md, c);
  const origEnumerate = () => nativeEnum.call(md);

  const state = {
    video: null,
    videoTrack: null,
    audioTrack: null,
    audioCtx: null,
    url: null,
    name: "",
    muted: false,
  };
  let canvasTimer = null;
  /** @type {{ id: string, total: number, parts: ArrayBuffer[], received: number, name: string, mime: string } | null} */
  let upload = null;
  /** @type {Blob|null} */
  let storedBlob = null;
  let storedName = "";

  const isArmed = () => !!(state.videoTrack && state.videoTrack.readyState === "live");

  function post(type, data) {
    window.postMessage({ __tlgFromCam: true, type, ...data }, "*");
  }
  function status(extra) {
    post("TLG_CAM_STATUS", {
      armed: isArmed(),
      name: state.name || storedName,
      hasVideo: !!storedBlob,
      muted: state.muted,
      ...extra,
    });
  }

  // ---------- getUserMedia / enumerateDevices ----------
  // Pedido sem deviceId ou com o deviceId falso → entrega o vídeo.
  // Pedido de outro aparelho (câmera real) → câmera real.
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
    if (fakeV) tracks.push(state.videoTrack.clone());
    if (fakeA) tracks.push(state.audioTrack.clone());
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
      // remove eventual cópia na instância para tudo cair no protótipo
      if (Object.prototype.hasOwnProperty.call(md, name)) delete md[name];
    } else {
      md[name] = fn;
    }
  }

  // ---------- captura da imagem ----------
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

  // ---------- ligar / desligar ----------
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
    Object.assign(state, { video: null, videoTrack: null, audioTrack: null, audioCtx: null, url: null, name: "", muted: false });
    try {
      md.dispatchEvent(new Event("devicechange"));
    } catch (_) {}
  }

  async function arm(blob, name) {
    disarm();
    const url = URL.createObjectURL(blob);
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

      // Áudio: passa pelo WebAudio para ir só para a live, sem tocar no alto-falante
      let audioTrack = null;
      let audioCtx = null;
      try {
        audioCtx = new AudioContext();
        const src = audioCtx.createMediaElementSource(video);
        const dest = audioCtx.createMediaStreamDestination();
        src.connect(dest);
        audioTrack = dest.stream.getAudioTracks()[0] || null;
        if (audioCtx.state === "suspended") await audioCtx.resume().catch(() => {});
      } catch (_) {
        audioTrack = null;
      }

      let muted = false;
      try {
        await video.play();
      } catch (_) {
        // Chrome bloqueou tocar com som (página sem clique ainda) → toca sem som
        muted = true;
        video.muted = true;
        await video.play();
      }

      const videoTrack = await captureVideoTrack(video);
      if (!videoTrack) throw new Error("Não foi possível capturar o vídeo (o Chrome não entregou a imagem).");

      Object.assign(state, { video, videoTrack, audioTrack, audioCtx, url, name, muted });
      video.addEventListener("pause", () => {
        if (state.video === video) video.play().catch(() => {});
      });
      try {
        md.dispatchEvent(new Event("devicechange"));
      } catch (_) {}
    } catch (err) {
      video.remove();
      URL.revokeObjectURL(url);
      throw err;
    }
  }

  // ---------- comandos vindos do content.js ----------
  window.addEventListener("message", async (ev) => {
    if (ev.source !== window || !ev.data || ev.data.__tlgToCam !== true) return;
    const msg = ev.data;
    try {
      if (msg.type === "CHUNK") {
        if (!upload || upload.id !== msg.id) {
          upload = { id: msg.id, total: msg.total, parts: new Array(msg.total), received: 0, name: msg.name, mime: msg.mime };
        }
        if (!upload.parts[msg.index]) upload.received++;
        upload.parts[msg.index] = msg.buf;
        if (upload.received === upload.total) {
          storedBlob = new Blob(upload.parts, { type: upload.mime || "video/mp4" });
          storedName = upload.name;
          upload = null;
          status({ reply: msg.reqId, uploaded: true });
        } else {
          post("TLG_CAM_ACK", { reply: msg.reqId, index: msg.index });
        }
      } else if (msg.type === "ARM") {
        if (!storedBlob) return status({ reply: msg.reqId, error: "Nenhum vídeo enviado para a página." });
        if (!isArmed() || state.name !== storedName) await arm(storedBlob, storedName);
        status({ reply: msg.reqId });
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
