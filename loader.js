// Iframe invisível da extensão dentro da aba do TikTok.
// Lê o vídeo salvo pelo painel (IndexedDB da extensão) e entrega o arquivo
// direto para a página — bem mais rápido que mandar em pedaços de texto.
(async () => {
  const nonce = location.hash.slice(1);
  const reply = (data) => parent.postMessage({ __tlgLoader: true, nonce, ...data }, "https://shop.tiktok.com");
  try {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("tlg-video", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("files");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const saved = await new Promise((resolve, reject) => {
      const req = db.transaction("files").objectStore("files").get("current");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (!saved || !saved.file) return reply({ error: "Nenhum vídeo salvo no painel." });
    reply({ file: saved.file, name: saved.file.name, fileId: saved.id });
  } catch (e) {
    reply({ error: String(e && e.message ? e.message : e) });
  }
})();
