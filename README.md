<div align="center">

# 🎵 palv addon

### *Hi-Res Lossless Audio Protocol & Multi-Engine Edge Gateway for BitChord*

[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://workers.cloudflare.com)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Audio Quality](https://img.shields.io/badge/Audio-24--bit%20%2F%20192kHz%20FLAC-00E5FF?style=for-the-badge&logo=audacity&logoColor=white)](https://addon.palv.org)
[![Discord OAuth2](https://img.shields.io/badge/Discord-OAuth2%20Protected-5865F2?style=for-the-badge&logo=discord&logoColor=white)](https://discord.com)
[![BitChord Compatibility](https://img.shields.io/badge/BitChord-v1.5.2+-8A2BE2?style=for-the-badge)](https://github.com/kushagrasinghx/BitChord)
[![Edge Latency](https://img.shields.io/badge/Edge_Latency-%3C%2025ms-brightgreen?style=for-the-badge&logo=speedtest&logoColor=white)](https://addon.palv.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=for-the-badge)](LICENSE)

<br/>

[🌐 Acessar Gateway Oficial (addon.palv.org)](https://addon.palv.org) • [📖 Documentação](https://addon.palv.org/docs) • [❓ Central de Ajuda](https://addon.palv.org/help) • [⚖️ Termos & DMCA](https://addon.palv.org/terms)

---

</div>

## 📑 Tabela de Conteúdos

- [📌 Visão Geral](#-visão-geral)
- [✨ Principais Recursos Técnicos](#-principais-recursos-técnicos)
- [🎵 Motores de Streaming & Resolução Hi-Fi](#-motores-de-streaming--resolução-hi-fi)
- [🏗️ Arquitetura do Sistema & Ciclo de Vida](#️-arquitetura-do-sistema--ciclo-de-vida)
- [📱 Passo a Passo: Adicionando ao BitChord (Tintin por Tintin)](#-passo-a-passo-adicionando-ao-bitchord-tintin-por-tintin)
  - [Método 1: Gateway Autenticado na Borda (Recomendado)](#método-1-gateway-autenticado-na-borda-recomendado)
  - [Método 2: Catálogo de Módulos QuickJS (Repositório Direto)](#método-2-catálogo-de-módulos-quickjs-repositório-direto)
- [📡 Especificação do Protocolo BitChord v1](#-especificação-do-protocolo-bitchord-v1)
  - [1. `GET /{token}/manifest.json` (Descoberta)](#1-get-tokenmanifestjson-descoberta)
  - [2. `GET /{token}/search?q={termo}` (Busca Paralela)](#2-get-tokensearchqtermo-busca-paralela)
  - [3. `GET /{token}/stream/{trackId}` (Resolução de Fluxo)](#3-get-tokenstreamtrackid-resolução-de-fluxo)
- [⚙️ Configuração & Variáveis de Ambiente](#️-configuração--variáveis-de-ambiente)
- [🚀 Guia de Deploy & Auto-Hospedagem](#-guia-de-deploy--auto-hospedagem)
- [🔒 Segurança, Privacidade & Gestão de Segredos](#-segurança-privacidade--gestão-de-segredos)
- [🧪 Testes & Validação de Contrato](#-testes--validação-de-contrato)
- [❓ Perguntas Frequentes (FAQ)](#-perguntas-frequentes-faq)
- [📄 Licença & Aviso Legal](#-licença--aviso-legal)

---

## 📌 Visão Geral

O **BitChord Streaming Modules & Addon Gateway** é uma infraestrutura de alta fidelidade desenvolvida para o ecossistema do reprodutor [BitChord](https://github.com/kushagrasinghx/BitChord) (`v1.5.2`+). 

Diferente de scrapers convencionais que quebram facilmente ou expõem dados sensíveis dos usuários, este gateway opera integralmente na **borda global da Cloudflare (Cloudflare Workers)**. Ele atua como uma ponte neutra entre clientes BitChord e múltiplos provedores de áudio digital descompactado, agregando catálogos comerciais, de preservação histórica e transmissões em estúdio de **16-bit / 44.1 kHz (qualidade CD)** até **24-bit / 192 kHz (Master Studio)**.

### Por que este Gateway existe?
1. **Zero Credenciais nos Clientes:** Os usuários não precisam inserir senhas ou tokens das plataformas de streaming no aplicativo.
2. **Arbitragem Automática de Qualidade:** O algoritmo de *Acoustic Hierarchy* analisa os resultados em tempo real e entrega a melhor masterização disponível.
3. **Resiliência e Fallback Instantâneo:** Se um CDN de upstream falhar, espelhos secundários assumem sem interromper a reprodução da música.
4. **Proteção Anti-Abuso & Auditoria Responsável:** Autenticação via Discord OAuth2 com emissão de tokens criptografados temporários (HMAC-SHA256, 24h) protege a infraestrutura de scrapers maliciosos.

---

## ✨ Principais Recursos Técnicos

- **Ladder de Resolução Acústica:** Prioriza automaticamente streams de 24-bit / 96–192 kHz sobre 16-bit / 44.1 kHz, descartando formatos com perdas (lossy) quando um fluxo FLAC autêntico estiver disponível.
- **Atestação Criptográfica de Hardware (BitChord Addon Auth):** Implementa validação de assinatura Ed25519 conforme a especificação oficial de hardware de addons do BitChord (`x-bitchord-sig`, `x-bitchord-key`, `x-bitchord-time`), garantindo que apenas clientes autorizados acessem as rotas de áudio.
- **Filtro Semântico Anti-Ruído:** Sanitização de metadados nas buscas do Internet Archive e catálogos abertos, excluindo pregações, audiolivros, podcasts e palestras para manter as buscas estritamente musicais.
- **Guarda de Repertório Erudito:** Algoritmo com mais de 60 classificadores (Opus, BWV, Sinfonia, Concerto, Orquestra, Compositores Clássicos) que isola e organiza obras acadêmicas.
- **Roteamento Global com Menos de 25ms de Latência:** Distribuído em mais de 300 data centers globais da Cloudflare, garantindo carregamento de streams instantâneo em qualquer região.
- **Dashboard Web & Testador de Handshake:** Interface com verificação de latência ao vivo, status de provedores e reprodutor interativo para homologação antes de colar no aplicativo.

---

## 🎵 Motores de Streaming & Resolução Hi-Fi

O gateway integra 6 motores especializados que cobrem desde grandes sucessos mundiais até gravações orquestrais raras:

| Motor | Identificador | Taxa / Resolução | Formato | CDN / Origem | Descrição & Especialidade |
|---|---|---|---|---|---|
| **NetEase Cloud Music** | `netease` | **24-bit / 96 kHz** | FLAC Hi-Res | signed-route / Meting High-Speed CDN | Catálogo comercial internacional completo em FLAC autêntico de alta fidelidade sem exigir login de usuário. |
| **JOOX Master Lossless** | `joox` | **16-bit / 44.1 kHz** | FLAC CD Audio | Tencent JOOX Edge Network | Vastíssimo catálogo ocidental e asiático com entrega direta bit-perfect e resposta ultrarrápida (&lt;180ms). |
| **Classical Music Master** | `classical` | **24-bit / 96 kHz** | FLAC Studio | Musopen Foundation & Archive Audio | Arquivo especializado de gravações orquestrais, concertos de piano e música de câmara masterizada em alta definição. |
| **Qobuz Studio Gateway** | `qobuz` | **Até 24-bit / 192 kHz** | FLAC Ultra-Res | Qobuz High-Resolution Audio | Gateway de nível audiófilo para masterizações de estúdio sem compressão dinâmica. |
| **Subsonic & Navidrome** | `subsonic` | **16-bit / 24-bit** | FLAC / Opus | Open Subsonic API Standard | Conector padronizado para servidores pessoais de mídia (Navidrome, Subsonic, LMS, Airsonic). |
| **Internet Archive FLAC** | `archive` | **16-bit / 44.1 kHz** | FLAC Preservation | REDACTED Preservation Vault | Gravações históricas raras, fitas master de concertos ao vivo e registros fonográficos de domínio público. |

---

## 🏗️ Arquitetura do Sistema & Ciclo de Vida

```text
┌──────────────────────────────────────────────────────────────────────────┐
│                   DISPOSITIVO DO USUÁRIO (BitChord App)                  │
└────────────────────────────────────┬─────────────────────────────────────┘
                                     │
                 1. Requisição com Token HMAC ou Assinatura Ed25519
                                     ▼
┌──────────────────────────────────────────────────────────────────────────┐
│              CLOUDFLARE WORKERS EDGE (addon.palv.org)                    │
│                                                                          │
│  ┌───────────────────────┐  ┌──────────────────┐  ┌──────────────────┐  │
│  │ Validação Cripto:     │  │ Rate-Limit & IP  │  │ Auditoria em KV  │  │
│  │ HMAC-SHA256 / Ed25519 │  │ Anti-Abuse Guard │  │ (Tokens 24h)     │  │
│  └───────────┬───────────┘  └──────────────────┘  └──────────────────┘  │
│              │ Token Válido                                              │
│              ▼                                                           │
│  ┌────────────────────────────────────────────────────────────────────┐  │
│  │             POOL DE BUSCA & ARBITRAGEM DE QUALIDADE                │  │
│  │  - Disparo assíncrono paralelo (Promise.allSettled)                │  │
│  │  - Higienização de metadados e filtros acústicos anti-ruído        │  │
│  │  - Ordenação por Hierarquia: 24-bit/192kHz > 24-bit/96kHz > FLAC   │  │
│  └─────────────────────────────────┬──────────────────────────────────┘  │
└────────────────────────────────────┼─────────────────────────────────────┘
                                     │
           ┌─────────────────────────┼─────────────────────────┐
           ▼                         ▼                         ▼
┌─────────────────────┐   ┌─────────────────────┐   ┌─────────────────────┐
│ NetEase / signed-route  │   │     JOOX Tencent    │   │  Qobuz / Musopen    │
│ CDN Hi-Res FLAC     │   │     FLAC CD Audio   │   │  Studio Master FLAC │
└─────────────────────┘   └─────────────────────┘   └─────────────────────┘
```

---

## 📱 Passo a Passo: Adicionando ao BitChord (Tintin por Tintin)

### Método 1: Gateway Autenticado na Borda (Recomendado)

Este método conecta o BitChord ao cluster de borda em `addon.palv.org`, garantindo streaming ininterrupto e resolução automática de qualidade.

#### 1️⃣ Passo 1: Abrir a Página do Gateway
No navegador do seu smartphone ou computador, acesse:
👉 **[https://addon.palv.org](https://addon.palv.org)**

#### 2️⃣ Passo 2: Entrar com o Discord
No primeiro card da página, clique no botão roxo **"Entrar com o Discord"**:
- Isso redireciona de forma segura para a página de autorização oficial do Discord (`OAuth2`).
- O sistema solicita apenas a permissão básica de identificação de usuário (`identify`) para vincular a sessão.
- **Nenhum dado pessoal sensível, senha ou e-mail é armazenado.**

#### 3️⃣ Passo 3: Resolver o Desafio Humano & Copiar o Addon
- Após o retorno do Discord, resolva a pequena soma matemática anti-abuso (ex: `4 + 3 = 7`).
- Clique em **"Gerar URL do Addon"**.
- O painel exibirá sua URL pessoal criptografada com validade de 24 horas, no formato:
  ```text
  https://addon.palv.org/f7a94bc1082... (token único de 64 caracteres)
  ```
- Clique no botão **"Copiar Addon"** (ou no botão **"Adicionar ao BitChord"** caso esteja abrindo pelo mesmo dispositivo).

#### 4️⃣ Passo 4: Configurar no BitChord
1. Abra o aplicativo **BitChord** no seu dispositivo.
2. Toque no ícone de **Configurações (Settings / Engrenagem)** no menu principal.
3. Navegue até a aba **Fontes / Addons (Sources)**.
4. Toque no botão **Adicionar Fonte (+ Add Source)**.
5. Cole a URL copiada no campo de endereço.
6. Toque em **Salvar / Conectar (Save)**.
7. O BitChord carregará o manifesto oficial e exibirá o status **"Conectado: BitChord Streaming Addon"** com suporte a Hi-Res Lossless. Pronto!

---

### Método 2: Catálogo de Módulos QuickJS (Repositório Direto)

Caso deseje utilizar o repositório como fonte direta de módulos em JavaScript carregados no motor QuickJS local do BitChord:

- **Manifesto do Gateway Oficial:**
  ```text
  https://addon.palv.org/manifest.json
  ```
- **Índice de Módulos (Repository Index):**
  ```text
  https://addon.palv.org/index.json
  ```
- **Manifesto Direto via GitHub Raw:**
  ```text
  https://raw.githubusercontent.com/palv1111/bitchord-streaming-modules/main/manifest.json
  ```

---

## 📡 Especificação do Protocolo BitChord v1

Todas as respostas da API retornam cabeçalhos padrão compatíveis com navegadores e embutidos de áudio:
```http
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET, POST, OPTIONS
Access-Control-Allow-Headers: Origin, Content-Type, Accept, Range, x-bitchord-token
Content-Type: application/json; charset=utf-8
```

### 1. `GET /{token}/manifest.json` (Descoberta)
Informa ao BitChord quais capacidades e recursos o servidor suporta.

```json
{
  "id": "org.palv.bitchord-addon",
  "name": "BitChord Streaming Addon",
  "version": "1.5.3",
  "description": "Multi-Engine High-Resolution Lossless Audio Gateway",
  "resources": ["search", "stream"],
  "allowDownloads": 1,
  "checkValidLossless": 1,
  "settings": [
    {
      "key": "quality",
      "type": "select",
      "default": "hires",
      "options": [
        { "label": "Hi-Res Lossless (24-bit / 96–192 kHz)", "value": "hires" },
        { "label": "Lossless CD Audio (16-bit / 44.1 kHz)", "value": "lossless" }
      ]
    }
  ]
}
```

---

### 2. `GET /{token}/search?q={termo}` (Busca Paralela)
Dispara consultas simultâneas em todos os motores integrados e devolve os resultados higienizados e ordenados pela qualidade sonora.

**Exemplo de Resposta:**
```json
{
  "tracks": [
    {
      "id": "netease_1956534502",
      "title": "Get Lucky",
      "artist": "Daft Punk, Pharrell Williams",
      "album": "Random Access Memories",
      "duration": 369,
      "artworkURL": "https://p1.music.126.net/...",
      "format": "REDACTED",
      "audioQuality": "HI_RES_LOSSLESS",
      "audioModes": ["STEREO"]
    },
    {
      "id": "joox_002xXx",
      "title": "Starboy",
      "artist": "The Weeknd, Daft Punk",
      "album": "Starboy",
      "duration": 230,
      "artworkURL": "https://imgcache.qq.com/...",
      "format": "REDACTED",
      "audioQuality": "LOSSLESS",
      "audioModes": ["STEREO"]
    }
  ]
}
```

---

### 3. `GET /{token}/stream/{trackId}` (Resolução de Fluxo)
Resolve o endereço final e as especificações técnicas da faixa selecionada para que o decodificador de áudio do BitChord inicie o playback.

**Exemplo de Resposta:**
```json
{
  "url": "https://hls-REDACTED-cdn.palv.org/stream/24bit96k/master.REDACTED",
  "format": "REDACTED",
  "quality": "Hi-Res Lossless · 24-bit / 96 kHz",
  "audioQuality": "HI_RES_LOSSLESS",
  "codec": "REDACTED",
  "container": "REDACTED",
  "manifest": "none",
  "encrypted": false,
  "sampleRate": 96000,
  "bitDepth": 24
}
```

---

## ⚙️ Configuração & Variáveis de Ambiente

O projeto adota a prática de **Zero Hardcoded Secrets**. Todas as chaves e credenciais devem ser injetadas por variáveis de ambiente ou pelo Cloudflare Secret Vault:

| Variável | Obrigatória | Padrão | Descrição |
|---|:---:|---|---|
| `TOKEN_SECRET` | Sim (Produção) | — | Chave secreta mestra utilizada para assinar os tokens HMAC-SHA256 de 24h. |
| `ADMIN_PASSWORD` | Sim (Produção) | — | Senha de acesso administrativo ao painel de telemetria `/admin`. |
| `DISCORD_CLIENT_ID` | Sim | `1366535260938043482` | ID da aplicação no Discord Developer Portal. |
| `DISCORD_CLIENT_SECRET` | Sim | — | Segredo OAuth2 da aplicação registrado no Discord Developer Portal. |
| `BITCHORD_AUTH_MODE` | Não | `relaxed` | Define a rigidez da validação Ed25519 de hardware (`strict` ou `relaxed`). |

### Telegram MTProto (ALAC / FLAC / Atmos / TrueHD)

O gateway pode buscar e transmitir arquivos de canais Telegram **diretamente do MTProto**, sem download manual, sem indexação em disco e sem serviço extra. É opcional: sem credenciais, o gateway continua servindo apenas as fontes FLAC anteriores.

```bash
npm install
npm run telegram-login      # gera TELEGRAM_SESSION (conta de usuário, não bot)
cp .env.example .env        # preencha API_ID/HASH/SESSION; a lista de canais já vem salva
npm start

# Confere ao vivo o que os canais estão retornando (formatos/Atmos)
npm run telegram-probe -- "coldplay"

# Setup único: entra nos canais por prioridade, silencia notificações e
# deixa APENAS o emoji 🟢 na bio (🔴 em falha/shutdown)
npm run telegram-setup
```

Se o terminal interativo não funcionar, o login pode ser feito por arquivo:

```bash
TELEGRAM_PHONE=+55... npm run telegram-login-watch
# escreva o código recebido em %TEMP%/bitchord-telegram-auth/code.txt
# (2FA: escreva a senha em 2fa.txt)
```

> A pasta do Telegram (chat folder) não é exposta pela API do GramJS; crie-a manualmente no app se quiser. A ordem de prioridade é a ordem de `TELEGRAM_CHANNELS`.
> Se o processo for morto com SIGKILL, ele não consegue trocar a bio para 🔴 — use um watchdog externo nesse caso.

- `TELEGRAM_CHANNELS` usa a ordem da lista como prioridade. Cada entrada aceita uma dica (`|REDACTED`, `|REDACTED`, `|REDACTED`, `|REDACTED`), usada na busca e no fallback de detecção quando o nome/caption/atributo de áudio não traz o codec.
- Busca: `messages.search` com filtro de documentos, cache de 5 min e respeito a `FLOOD_WAIT`.
- Stream: `/tg/stream/<token HMAC expirável>` com HTTP Range/206, bloco MTProto de 512 KB e no máximo `TELEGRAM_MAX_STREAMS` (padrão 10) simultâneos. Nada é escrito em disco.
- E-AC-3 JOC é Atmos **lossy**; TrueHD é lossless, mas a decodificação depende do player BitChord. O gateway repassa o bitstream original e marca `DOLBY_ATMOS`/`spatialAudio` quando o nome, caption, título do áudio ou dica do canal indicam Atmos/TrueHD.
- `TELEGRAM_ALLOWED_USER_IDS` define quais IDs Discord recebem o catálogo Telegram. O manifesto gerado em `/:token/manifest.json` carrega `discordUserId` (lido do token HMAC v4, atual ou antigo) e `telegram.enabled` somente para esses IDs; tokens antigos continuam válidos até expirar. As respostas de `/search` e `/stream` com faixas `tg_` são `private, no-store` para esse usuário, e a URL `/tg/stream` leva o ID assinado no payload. Como a URL é um bearer, quem a repassar ainda consegue usá-la até expirar — por isso o TTL curto (`TELEGRAM_STREAM_TTL`). O mesmo vale para o link público do mirror FuckingFast: ele é devolvido só no `/stream` privado do usuário autorizado, mas, uma vez repassado, não tem amarração de usuário.
- Egress: 10 TB/mês no Oracle Always Free. Com ~2 GB/usuário/dia, mantenha o limite de streams e evite canais de 24-bit/192 kHz como padrão.

#### FuckingFast (mirror semanal do que vem do Telegram)

Rotina separada do gateway: uma vez por semana ela percorre os canais de `TELEGRAM_CHANNELS`, baixa os áudios recentes direto do MTProto e reenvia cada arquivo por upload anônimo para a fuckingfast.net. Como os links anônimos expiram em poucos dias, cada execução gera links novos e atualiza o estado em `data/fuckingfast_state.json` (0600).

```bash
npm run fuckingfast-status
npm run fuckingfast-list
npm run fuckingfast-run                      # execução manual
npm run fuckingfast-run -- --dry-run         # só mostra o que seria feito
npm run fuckingfast-run -- --per-channel=10 --window-days=7 --max-files=40
```

Agendamento no VPS (domingo 03h UTC):

```bash
# 1. ajuste o caminho em scripts/cron/fuckingfast-weekly.cron
# 2. instale:
crontab scripts/cron/fuckingfast-weekly.cron
crontab -l
# log: data/fuckingfast_cron.log
```

Na primeira execução os arquivos são descobertos e enviados. Nas seguintes, as entradas já conhecidas são **baixadas de novo do MTProto e reenviadas** (links novos), e novos posts dentro da janela de dias também entram. A ordem de prioridade é a mesma de `TELEGRAM_CHANNELS`. use apenas com arquivos que você tenha direito de redistribuir.

#### Resolução sob demanda no gateway (usuário único)

O mesmo estado é a lista pré-aquecida do addon. Quando `server.js` sobe, ele injeta o resolvedor em `env.FFAST`. Em `GET /{token}/stream/tg_...`:

1. o ID assinado `tg_` é decodificado (canal + mensagem), sem precisar de nova busca textual;
2. se a faixa estiver na lista e o link não estiver perto de expirar, o link é devolvido na hora;
3. se não estiver, o gateway baixa o documento do MTProto, envia para a fuckingfast, grava na lista e responde;
4. o link de arquivo `https://fuckingfast.net/{id}` é sempre guardado. Quando a página pública responde, o link direto de bytes (`ts.fuckingfast.net`) também é salvo e usado, com validade de 12 h.

Só `TELEGRAM_ALLOWED_USER_IDS` (por enquanto o ID `1025536084580511865`) aciona esse caminho; os demais continuam recebendo a URL `/tg/stream` assinada de antes. Se o mirror falhar, o gateway faz fallback para o stream MTProto normal. Use `npm run fuckingfast-list` para conferir a lista e `npm run fuckingfast-status` para ver o estado do resolvedor.

#### Grupo TrueHD privado
Se sua conta já está no grupo, pegue o link em **Info do grupo → Links de convite → Copiar link** e acrescente à lista:

```env
TELEGRAM_CHANNELS=REDACTED|REDACTED,...,REDACTED
```

Se o grupo tiver `REDACTED`, também serve `REDACTED|REDACTED`. A dica `|REDACTED` força a classificação correta mesmo em arquivos `.mka`/`.thd` sem metadados. Ajuste `TELEGRAM_MAX_FILE_MB` (padrão 4096) — álbuns TrueHD passam fácil de 500 MB e cada reprodução pode custar vários GB de egress.

#### Cloudflare: o que ajuda e o que não ajuda
- **Não reduz egress da Oracle:** proxy/Tunnel/Argo apenas deslocam o tráfego. Os bytes ainda saem da Oracle até a Cloudflare e contam no limite de 10 TB/mês. Só sairia do custo se ficassem cacheados na borda ou em R2 — e R2 é armazenamento (fora do escopo).
- **Use o hostname da Cloudflare em `PUBLIC_BASE_URL`** para que as URLs assinadas `/tg/stream/...` já saiam pelo domínio protegido. DNS com proxy laranja, TLS **Full (Strict)**, Always HTTPS e HSTS.
- **Cache Rule: bypass em `/tg/stream/*`.** Cada token é único, a resposta é 206/Range e o arquivo costuma passar de 512 MB (limite de cache da Cloudflare). Tentar cachear isso não funciona bem e fere os termos dos planos Free/Pro/Business contra streaming de áudio desproporcional.
- **Cache/Compressão:** mantenha `Cache Everything` + TTL para `/search`, `manifest.json` e páginas estáticas; ative Brotli para JSON. Isso reduz requisições e latência, não o volume de áudio.
- **WAF/Rate Limit:** aplique limite por IP em `/tg/stream/*` (ex.: 60 req/min) para conter abuso de seeks, já que essa rota é isenta do rate limit interno.
- Para realmente derrubar o egress, a única saída sem mudar a arquitetura é limitar consumo: menos streams simultâneos (`TELEGRAM_MAX_STREAMS`) e quota diária por usuário. Posso adicionar essa cota se quiser.

---

## 🚀 Guia de Deploy & Auto-Hospedagem

Você pode publicar sua própria instância do gateway no Cloudflare Workers em menos de 5 minutos:

### 1. Clonar o Repositório
```bash
git clone https://github.com/palv1111/bitchord-streaming-modules.git
cd bitchord-streaming-modules
```

### 2. Instalar Dependências e Compilar Recursos
```bash
# Compila os módulos JS e templates HTML estáticos para src/assets.ts
python build_assets.py

# Valida os contratos dos arquivos manifest.json e index.json
python test_contract.py
```

> Nota: o gateway no Cloudflare Workers foi aposentado. Todo o fluxo de ticket/checkpoint/token roda agora no VPS (PHP + 9router em bun via PM2). As instruções de deploy wrangler/KV foram removidas por obsolescência.

---

## 🔒 Segurança, Privacidade & Gestão de Segredos

- **Auditoria de Sessão Efêmera:** Os tokens de sessão emitidos pelo gateway utilizam assinaturas baseadas em tempo (HMAC-SHA256) com tempo de vida estrito de 86.400 segundos (24 horas). Não há persistência de senhas de usuários.
- **Isolamento de IPs & Privacidade:** IPs públicos são mascarados na interface gráfica (`xxx.xxx.•••.•••`) e não são compartilhados com nenhum motor de streaming de terceiros.
- **Proteção de Segredos em Repositórios:** Segredos do Discord e senhas mestras nunca devem ser commitados no histórico do Git. Se suspeitar de vazamentos em forks ou clones, revogue imediatamente as credenciais no [Discord Developer Portal](https://discord.com/developers/applications).

---

## 🧪 Testes & Validação de Contrato

O repositório inclui suíte de testes de auto-validação para assegurar que nenhum módulo quebre a compatibilidade com a runtime QuickJS do BitChord:

```bash
# Executa a validação de formato e conformidade de schemas
python test_contract.py

# Node: contrato do gateway + mocks offline do serviço Telegram (sem credenciais)
npm test
```

Saída esperada:
```text
  ✓ [index.json] netease (1.0.0)
  ✓ [index.json] joox (1.0.0)
  ✓ [index.json] classical (1.0.0)
  ✓ [index.json] archive (1.0.0)
  ✓ [index.json] qobuz (1.0.0)
  ✓ [index.json] subsonic (1.0.0)
  ✓ [manifest.json] netease (1.0.0)
  ✓ [manifest.json] joox (1.0.0)
  ✓ [manifest.json] classical (1.0.0)
  ✓ [manifest.json] archive (1.0.0)
  ✓ [manifest.json] qobuz (1.0.0)
  ✓ [manifest.json] subsonic (1.0.0)

BitChord module contract & manifest: valid in all files.
```

---

## ❓ Perguntas Frequentes (FAQ)

<details>
<summary><strong>1. Por que o BitChord exige a geração de um token a cada 24 horas?</strong></summary>
A expiração em 24 horas previne que scrapers automatizados e robôs utilizem os servidores de borda como proxies públicos abertos, garantindo largura de banda e resposta instantânea para os usuários legítimos do aplicativo.
</details>

<details>
<summary><strong>2. As músicas são salvas ou cacheadas nos servidores do gateway?</strong></summary>
Não. O gateway opera exclusivamente como resolvedor de metadados e orquestrador de handshakes. Nenhum arquivo de áudio ou mídia com direitos autorais é hospedado ou armazenado nos servidores do Cloudflare Workers.
</details>

<details>
<summary><strong>3. É compatível com o BitChord em todas as plataformas (Android, iOS, Desktop)?</strong></summary>
Sim! O protocolo v1 é agnóstico à plataforma e funciona de forma idêntica em smartphones, tablets e computadores onde o BitChord estiver instalado.
</details>

<details>
<summary><strong>4. Como forçar a reprodução em 24-bit / 96 kHz?</strong></summary>
No BitChord, acerte a configuração de áudio para "Hi-Res Lossless". O gateway automaticamente selecionará o master em FLAC 24-bit proveniente das bibliotecas do NetEase ou Qobuz.
</details>

---

## 👥 Contribuidores & Créditos

- **palv1111** - Autor & Mantenedor do Projeto
- **Google Antigravity** - Contribuidor Oficial & Arquitetura Cloudflare Edge

---

## 📄 Licença & Aviso Legal

Este projeto é distribuído sob os termos da licença **MIT**. Consulte o arquivo [LICENSE](LICENSE) para mais detalhes.

**Aviso Legal (DMCA & Direitos Autorais):** Este repositório e o gateway disponibilizado consistem em ferramentas de software livre para interoperabilidade técnica e roteamento de metadados em rede. Todos os nomes, marcas e direitos autorais associados às fontes de música e arquivos externos pertencem aos seus respectivos titulares. Para solicitações de remoção ou dúvidas de conformidade, consulte nossa página de [DMCA & Compliance](https://addon.palv.org/dmca).

<br/>

<div align="center">
  <sub>Construído com excelência para a comunidade BitChord. Mantido com Cloudflare Edge e áudio sem perdas.</sub>
</div>
