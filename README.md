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
| `background.js` | Abre side panel no clique do ícone |
| `manifest.json` | MV3 + permissão `sidePanel` |
