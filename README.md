# TikTok Live Guard

Extensão Chrome que:
1. **Encerra a LIVE** ao detectar violação (bolinha no triângulo)
2. **Encerra a LIVE** quando o **timer** (1–8 horas) zerar
3. Fica aberta no **painel lateral** do Chrome (não some ao clicar fora)

## Instalar / atualizar

1. Abra `chrome://extensions`
2. Ative **Modo do desenvolvedor**
3. Se já estiver instalada: clique em **Recarregar** ⟳ na extensão  
   Senão: **Carregar sem compactação** → pasta  
   desta extensão (onde está o `manifest.json`)

## Painel lateral (não é popup)

1. Clique no ícone da extensão na barra do Chrome  
2. O painel abre **na lateral** e **permanece aberto**  
3. Clique de novo no ícone para fechar, ou no X do painel  

Não precisa deixar um popup flutuante: o side panel fica fixo enquanto você usa o dashboard.

## Como usar

1. Abra o Console de LIVE do TikTok Shop (deixe a aba aberta)
2. Abra o painel da extensão
3. **Proteção (violação)** → LIGADO (encerra se aparecer a bolinha vermelha)
4. **Timer de LIVE** → escolha 1h…8h → **Start**
5. Cronômetro grande conta regressivo; no zero encerra a LIVE
6. **Stop** cancela o timer

### Delays (PC lento)

- **Delay ao detectar** — espera após ver violação/timer  
- **Delay entre cliques** — entre power e Confirmar  
  Sugestão: 2500–4000 ms

## Arquivos

| Arquivo | Função |
|---------|--------|
| `sidepanel.html` | UI do painel lateral |
| `sidepanel.js` / `.css` | Controles + cronômetro |
| `content.js` | Detecção + cliques na página |
| `background.js` | Abre o painel; chama o Grok (AUTO-RESPOSTA); reinjeta a extensão ao atualizar |
| `manifest.json` | MV3 + permissão `sidePanel` |
| `video-cam.js` | Câmera virtual com o vídeo em loop + mixer de áudio (roda no contexto da página) |

## Live com Vídeo (aba 🎬 Live)

Inicia a LIVE sozinha com um vídeo do PC tocando em loop como câmera.

1. Abra o **Console de LIVE** do TikTok Shop (recarregue com F5 depois de atualizar a extensão)
2. No painel, aba **🎬 Live**: escolha o vídeo (fica salvo), digite o título e aperte **▶ COMEÇAR**
3. A extensão envia o vídeo para a aba, clica em **Iniciar LIVE**, escolhe
   **“Live Guard – Vídeo em loop”** e **“Live Guard – Áudio do vídeo”** e clica em **Iniciar**
4. Se “Iniciar o timer junto” estiver marcado, o timer começa quando a LIVE subir

Observações:
- Use **vídeo vertical (1080x1920)**: o TikTok transmite em pé e corta vídeo horizontal.
- MP4 (H.264), MOV (H.264) ou WebM. **Vídeo HEVC/H.265 (padrão do iPhone) não funciona**: o Chrome toca só o
  som e a LIVE fica preta. A extensão avisa ao escolher o vídeo e bloqueia o COMEÇAR. Converta com:
  `ffmpeg -i entrada.mov -c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p -c:a aac -b:a 128k -movflags +faststart saida.mp4`
- O áudio do vídeo vai para a live e não toca no seu alto-falante. Se o Chrome bloquear o som,
  clique uma vez na página do TikTok e aperte COMEÇAR de novo.
- **Modo Prática** usa a opção “Prática” do TikTok (ensaio que não fica público).
- O título só é preenchido se o TikTok mostrar um campo de título no caminho de início.
- A LIVE pode levar até ~30 s para aparecer como iniciada.
- O vídeo é enviado para a aba **só na primeira vez**: depois ele fica guardado na própria aba
  (mesmo após F5) e o COMEÇAR é imediato. Trocar de vídeo envia de novo uma vez.

### 📌 Fixar produto automático (aba 🎬 Live)
- Com a LIVE no ar, fixa o **produto nº N** da lista “Comprar agora” (padrão: 1).
- A cada **X segundos** (padrão: 60) renova: **desfixa e fixa de novo**, ou clica em **“+60 s”**
  (se o botão não aparecer, desfixa e fixa).
- Funciona também em LIVE iniciada sem o COMEÇAR. Com duas cópias da extensão ligadas, só uma fixa.

### 🤖 AUTO-RESPOSTA (aba própria 🤖 Auto-resposta)
- **ATIVAR** on/off, **Descrição do produto** (vai para a IA) e **API KEY do Grok** (xAI).
- Com a LIVE no ar, lê os comentários **novos** do chat, manda as perguntas ao Grok e responde no
  chat assim: `@nome "pergunta" resposta` (cortado no limite do chat, padrão 100 letras).
- Pedido enviado ao Grok: “formule uma resposta para a seguinte pergunta: …” + DESCRIÇÃO DO PRODUTO
  + Observações (respostas curtas; só sobre o produto, irônico em comentário engraçado; só a
  resposta; ofensa → OFENSA). A extensão acrescenta um limite de caracteres por causa do chat.
- Resposta **OFENSA** = não responde. Comentários antigos (antes de ligar) não são respondidos.
- **Responder**: só perguntas (padrão) ou todos os comentários. **Intervalo mín.** entre respostas.
- **Modelo**: vazio = escolhe sozinho um modelo rápido da sua conta. Botão **🧪 Testar resposta**.
- A chave fica só no armazenamento local da extensão e é usada só pelo background (nunca na página).

### Áudio (aba 🎬 Live)
- **Som do vídeo**: liga/desliga e volume (0–200%). Vale na hora, com a LIVE no ar.
- **Fonte de áudio secundária**: qualquer entrada de áudio do PC (microfone Realtek,
  *Mixagem estéreo / Stereo Mix*, *CABLE Output* do VB-Audio…), com volume próprio.
  Para mandar o som do PC (ex.: música no Media Player), use Mixagem estéreo ou um cabo virtual:
  o Chrome não captura alto-falantes diretamente, só entradas.
- **🖥 Som do PC**: na fonte secundária, escolha *Som do PC*. Aparece um botão rosa 🎵 na aba do
  TikTok: clique, escolha **Tela inteira** e marque **Compartilhar áudio do sistema**. Entra na LIVE
  tudo que toca no computador (só o som; a imagem da tela é descartada). Para parar: *Parar
  compartilhamento* do Chrome ou troque a fonte.
- **Medidor de sinal** embaixo de cada volume: mostra se o som está chegando na LIVE.
  “Sem sinal nesta fonte” = nenhum som está entrando nela (ex.: música tocando nos alto-falantes).
- Música do PC com VB-Audio: em *Configurações → Sistema → Som → Mixer de volume*, mude a **saída**
  do player para **CABLE Input** e escolha **CABLE Output** na extensão. Para continuar ouvindo:
  *Painel de som → Gravação → CABLE Output → Propriedades → Escutar → Escutar este dispositivo*.
