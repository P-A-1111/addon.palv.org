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

### 3. Configurar Segredos no Cloudflare Workers
```bash
# Instale a CLI do Wrangler caso não possua
npm install -g wrangler

# Autentique na sua conta Cloudflare
npx wrangler login

# Defina os segredos obrigatórios
npx wrangler secret put TOKEN_SECRET
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put DISCORD_CLIENT_SECRET
```

### 4. Criar o Namespace do Cloudflare KV (Audit Log & Sessions)
```bash
npx wrangler kv:namespace create BITCHORD_KV
```
Copie o ID gerado para a seção `kv_namespaces` no seu `wrangler.toml`:
```toml
[[kv_namespaces]]
binding = "BITCHORD_KV"
id = "SEU_KV_NAMESPACE_ID_AQUI"
```

### 5. Publicar na Borda
```bash
npx wrangler deploy
```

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
