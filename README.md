<p align="center"><img src="public/logo-mark.svg" width="64" alt="Logo do Stormusic"></p>
<h1 align="center">Stormusic</h1>
<p align="center">Player de música local-first com Supermix adaptativo, downloads automáticos, migração do Spotify e áudio nativo para Android e Windows.</p>

<p align="center">
  <a href="https://github.com/Thomas4ugust0/Stormusic/actions/workflows/android-release.yml"><img src="https://github.com/Thomas4ugust0/Stormusic/actions/workflows/android-release.yml/badge.svg?branch=phone-dist" alt="Android Release"></a>
  <a href="https://github.com/Thomas4ugust0/Stormusic/actions/workflows/desktop-windows.yml"><img src="https://github.com/Thomas4ugust0/Stormusic/actions/workflows/desktop-windows.yml/badge.svg?branch=phone-dist" alt="Windows Release"></a>
  <a href="RELEASE_NOTES.md"><img src="https://img.shields.io/badge/Vers%C3%A3o-1.4.6-E50C16" alt="Versão 1.4.6"></a>
  <img src="https://img.shields.io/badge/Plataformas-Android%20%7C%20Windows%20%7C%20PWA-18181F" alt="Plataformas: Android, Windows e PWA">
</p>

<p align="center">
  <a href="https://github.com/Thomas4ugust0/Stormusic/releases/tag/channel-stable"><strong>Baixar versão estável</strong></a> ·
  <a href="https://github.com/Thomas4ugust0/Stormusic/releases/tag/channel-beta"><strong>Canal Beta</strong></a> ·
  <a href="#sobre-o-produto"><strong>Funcionalidades</strong></a> ·
  <a href="#arquitetura-e-tecnologias"><strong>Arquitetura</strong></a> ·
  <a href="#execução-local-e-build"><strong>Execução local</strong></a> ·
  <a href="RELEASE_NOTES.md"><strong>Notas da versão</strong></a>
</p>

## Sobre o produto

O **Stormusic** é um player de música *local-first* construído para entregar descoberta personalizada, reprodução contínua sem anúncios e escuta offline confiável — sem depender de contas externas, nuvem proprietária ou servidores intermediários pagos. Todo o perfil musical, histórico, playlists e cache offline permanecem sob controle local no dispositivo.

A experiência foi estruturada em seis pilares principais:

1. **Supermix adaptativo e perfil musical:** modelo de gosto local com decaimento temporal (meia-vida de 21 dias) que combina sinais explícitos (*Gostei* / *Não gostei*), tempo de escuta e artistas escolhidos no onboarding. O algoritmo equilibra ~70% de faixas validadas e ~30% de descoberta com limite anti-monopólio por artista, além de 20 playlists diárias rotativas por gênero.
2. **Reprodução nativa e normalização de volume:** no Android, o `PlaybackService` (Media3 / ExoPlayer) mantém a fila ativa em segundo plano, integra controles na notificação e no **Android Auto**, e aplica normalização de volume BS.1770 com limitador *look-ahead* de picos em PCM. No Windows, o app portátil em Electron oferece modo janela completa e miniplayer flutuante (*widget*) com EQ e *crossfade*.
3. **Downloads automáticos e modo offline real:** plano diário que mantém automaticamente até **120 minutos** (até 40 faixas) prontos no dispositivo com transferências paralelas via HTTP `Range`, retomada automática em quedas de rede e renovação inteligente das faixas já ouvidas.
4. **Migração do Spotify e playlists completas:** importe o pacote oficial do Spotify (*"Baixe seus dados"* em `.zip` ou `.json`, incluindo Dados da conta e Histórico ampliado) para calibrar o Supermix e mesclar suas curtidas automaticamente, ou traga playlists públicas por link (`open.spotify.com/playlist/...`). Crie, renomeie, reorganize e pesquise faixas diretamente dentro de cada playlist.
5. **Qualidade de catálogo e anti-repetição inteligente:** filtro de estúdio que bloqueia gravações ao vivo com plateia, DVDs, karaokês, podcasts e reações em todas as camadas, aliado a um intervalo configurável de **1 a 10 dias sem repetição** capaz de reconhecer remasters, canais VEVO e vídeos oficiais da mesma música.
6. **Atualizações diretas no app e portabilidade de perfil:** verificação automática de novas versões no GitHub com *patch notes* dentro do app, verificação SHA-256, alternância entre os canais **Estável** e **Beta**, e exportação/importação portátil do perfil por código.

## Download e canais de lançamento

Os binários oficiais são compilados e publicados automaticamente via GitHub Actions nas [Releases](https://github.com/Thomas4ugust0/Stormusic/releases):

| Plataforma | Canal Estável (`phone-dist`) | Canal Beta (`beta`) |
| :--- | :--- | :--- |
| **Android (APK `arm64-v8a`)** | [`Stormusic-stable.apk`](https://github.com/Thomas4ugust0/Stormusic/releases/tag/channel-stable) | [`Stormusic-beta.apk`](https://github.com/Thomas4ugust0/Stormusic/releases/tag/channel-beta) |
| **Windows (Portátil `x64`)** | [`Stormusic-Windows-stable-x64.exe`](https://github.com/Thomas4ugust0/Stormusic/releases/tag/channel-stable) | [`Stormusic-Windows-beta-x64.exe`](https://github.com/Thomas4ugust0/Stormusic/releases/tag/channel-beta) |

> Dentro do próprio aplicativo (**Biblioteca → Atualizações**), é possível ativar ou desativar o toggle **Receber atualizações Beta** a qualquer momento e acompanhar as novidades de cada versão em [RELEASE_NOTES.md](RELEASE_NOTES.md).

## Arquitetura e tecnologias

O Stormusic compartilha a mesma interface em React/TypeScript entre Android, Windows e PWA, delegando a extração e a reprodução para motores nativos otimizados por plataforma:

<p align="center">
  <img src="https://img.shields.io/badge/React%2019-20232A?style=for-the-badge&logo=react&logoColor=61DAFB" alt="React 19">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/Vite%208-646CFF?style=for-the-badge&logo=vite&logoColor=white" alt="Vite 8">
  <img src="https://img.shields.io/badge/Tailwind%20CSS%204-0F172A?style=for-the-badge&logo=tailwindcss&logoColor=38BDF8" alt="Tailwind CSS 4">
  <img src="https://img.shields.io/badge/Android%20Media3-3DDC84?style=for-the-badge&logo=android&logoColor=0A0A0C" alt="Android Media3">
  <img src="https://img.shields.io/badge/Python%203.14-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python 3.14">
  <img src="https://img.shields.io/badge/Electron-2B2E3A?style=for-the-badge&logo=electron&logoColor=9FEAF9" alt="Electron">
  <img src="https://img.shields.io/badge/GitHub%20Actions-2088FF?style=for-the-badge&logo=githubactions&logoColor=white" alt="GitHub Actions">
</p>

| Camada | Tecnologia | Finalidade |
| :--- | :--- | :--- |
| [Interface Web / UI](src/) | React 19, TypeScript, Vite 8, Tailwind CSS 4 | SPA responsiva com player flutuante, folha em tela cheia com gesto de arraste, letras via LRCLIB, playlists, migração do Spotify e motor de recomendação local |
| [App Android Nativo](android/) | Java 17, AndroidX Media3 (ExoPlayer + MediaLibraryService), WebViewCompat | Reprodução em segundo plano, integração com Android Auto, snapshots incrementais via `WebMessage`, normalização BS.1770 (`PlaybackGain`) e auto-updater no app |
| [Motor Android Embarcado](android/app/src/main/python/stormusic_engine.py) | Python 3.14 (Chaquopy), `yt-dlp`, QuickJS | Extração multi-cliente local com priorização do play atual, busca estruturada no YouTube Music + Deezer, download paralelo com HTTP `Range` e quarentena automática |
| [App Desktop Windows](desktop/) | Electron 45, `electron-builder` | Executável portátil sem instalação, miniplayer flutuante (*widget*), controle de volume dedicado e atualizador automático com verificação SHA-256 |
| [Servidor Local / Relay](server/) | Node.js 22+, TypeScript, worker Python `yt-dlp` | Motor local para Desktop e modo PWA/Termux com API de biblioteca, planejamento de downloads, busca, resolução de streams e proxy de playlists públicas do Spotify |
| [Automação e Build](phone/) | Bash, Gradle 8.11, GitHub Actions | Scripts reproduzíveis de compilação do QuickJS e APK no celular/Termux e pipelines automatizados de publicação para Android e Windows |

### Estrutura do repositório

```text
Stormusic/
├── .github/
│   └── workflows/
│       ├── android-release.yml     # Build assinado do APK e publicação nos canais stable/beta
│       └── desktop-windows.yml     # Empacotamento portátil Windows x64, smoke test e manifest
├── android/
│   └── app/
│       ├── src/main/
│       │   ├── java/app/stormusic/ # MainActivity, PlaybackService, LocalEngine, PlaybackGain, AppUpdater
│       │   ├── python/             # stormusic_engine.py (extrator embarcado via Chaquopy)
│       │   └── res/                # Ícones, atalhos e descritor Android Auto
│       ├── src/test/               # Testes unitários Java (JUnit) e Python (unittest)
│       └── build.gradle            # Configuração Android SDK 35, Media3 e Chaquopy
├── desktop/
│   ├── main.mjs                    # Processo principal Electron, janela compacta e ciclo de vida
│   ├── relay.mjs                   # Gerenciamento do servidor local embarcado
│   ├── updater.mjs                 # Auto-updater portátil com verificação SHA-256
│   └── package.json                # Metadados de versão e configuração do electron-builder
├── phone/
│   ├── build-android.sh            # Compilação completa (QuickJS + Vite android + Gradle APK)
│   ├── build-quickjs.sh            # Compilação nativa do binário QuickJS para arm64
│   ├── install-android.sh          # Abertura direta do instalador de pacotes no Termux
│   └── start.sh                    # Execução do modo servidor local no celular
├── public/                         # Ícones PWA, logo vetorial e assets estáticos
├── server/                         # Relay HTTP, library, planner, resolver, spotify e testes de UI/integração
├── src/
│   ├── components/                 # Downloads, Lyrics, PlaylistView, SpotifyImportModal, ProfilePanel, DesktopPlayer
│   ├── lib/                        # taste, supermix, nativePlayer, player, playlists, spotifyImport, listeningPolicy
│   ├── App.tsx                     # Shell principal, navegação, player e orquestração de estado
│   └── index.css                   # Tokens visuais obsidian, animações e controles de áudio
├── RELEASE_NOTES.md                # Histórico de versões consumido automaticamente pelos workflows
├── package.json                    # Scripts de desenvolvimento, build e testes
└── vite.config.ts                  # Configuração de build para Web/PWA, Desktop e Android
```

## Execução local e build

### Pré-requisitos

- **Node.js 22+** e **npm**
- **Python 3.11+** (para o worker local de áudio e testes do motor)
- **JDK 17** e **Android SDK 35 / NDK** (somente para compilar o APK Android)

### Passo a passo

```bash
# 1. Clone o repositório e entre na pasta
git clone https://github.com/Thomas4ugust0/Stormusic.git
cd Stormusic

# 2. Instale as dependências do frontend/servidor
npm ci

# 3. Inicie o servidor local de áudio e a interface em desenvolvimento
npm run relay
npm run dev
```

### Comandos úteis

| Comando | Ação |
| :--- | :--- |
| `npm run dev` | Sobe a interface React/Vite em modo desenvolvimento com HMR. |
| `npm run relay` | Inicia o servidor local de áudio, busca e downloads (`server/standalone.ts`). |
| `npm run build` | Gera o build de produção web/PWA em `dist/`. |
| `npm run desktop` | Compila a interface e abre o Stormusic Desktop (Electron) localmente. |
| `npm run package:desktop` | Gera o executável portátil para Windows (`desktop/build/windows/`). |
| `bash phone/build-android.sh` | Compila QuickJS, bundle Android e gera `app-debug.apk` (use `--release` com keystore). |
| `bash phone/install-android.sh` | Abre o instalador nativo do Android pelo Termux com o APK recém-gerado. |
| `npm run test:unit` | Executa a suíte de testes unitários da camada de domínio (`src/lib/*.test.ts`). |
| `npm run test:relay` | Executa os testes de servidor, integração e interface (`server/*.test.ts`). |
| `PYTHONPATH=android/app/src/main/python python3 -m unittest discover -s android/app/src/test/python` | Executa a suíte de testes do motor Python embarcado do Android. |
| `bash android/gradlew -p android testDebugUnitTest` | Executa os testes unitários Java (anti-repetição, normalização de volume, fila offline e updater). |

## Qualidade e validação

O repositório mantém testes automatizados cobrindo todas as camadas críticas do player:

- **Domínio e recomendações (`src/lib/*.test.ts`):** algoritmo Supermix 70/30, filtro anti-plateia/estúdio, intervalo anti-repetição, migração do Spotify (`.zip` / `.json` / playlists), transferência de perfil com rollback, máquina de estados do player e ponte nativa com snapshots delta.
- **Interface e servidor (`server/*.test.ts`):** fluxos completos em JSDOM para modo Android nativo e Web/Desktop, exclusão segura durante lotes de download, letras, relay e resolução de áudio.
- **Motor Android (`android/app/src/test/`):** downloads HTTP 206 com retomada parcial, concorrência, priorização do play sobre downloads em segundo plano, deduplicação de versões oficiais/remasters, normalização BS.1770 e validação de atualizações.

## Criador

| <a href="https://github.com/Thomas4ugust0"><img src="https://github.com/Thomas4ugust0.png" width="140" alt="Thomas Araujo"/><br><sub><b>Thomas Araujo</b></sub></a><br>`AUTOR & ENGENHARIA` |
| :---: |

---

<p align="center">
  Consulte o histórico completo de melhorias em <a href="RELEASE_NOTES.md"><strong>RELEASE_NOTES.md</strong></a>.
</p>
