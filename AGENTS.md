# Atualizações do Stormusic no Android

## Instalação local no celular (Termux)
Ao concluir uma atualização para este celular, abra o instalador de pacotes pelo Termux com o APK recém-gerado. Para o APK de debug, execute `bash phone/install-android.sh`. O usuário confirma a instalação na tela do Android.

## Canais de lançamento e Patch Notes (obrigatório)
- **Branches de distribuição:**
  - `phone-dist` (padrão): canal **Estável** (`channel-stable`) — funcionalidades consolidadas.
  - `beta`: canal **Beta** (`channel-beta`) — novidades e testes para quem ativar o toggle **Receber atualizações Beta** no app.
- **Resumo obrigatório de cada atualização (`RELEASE_NOTES.md`):**
  - Antes de commitar/publicar qualquer atualização nas branches `phone-dist` ou `beta`, adicione uma nova seção no topo de `RELEASE_NOTES.md` no formato `## [X.Y.Z] — Título curto` com itens objetivos (`- ...`) em português claro para o usuário final.
  - O workflow `.github/workflows/android-release.yml` lê automaticamente o bloco mais recente de `RELEASE_NOTES.md` para preencher as **patch notes** exibidas dentro do app e na release do GitHub.
- **Versionamento sincronizado (`android/app/build.gradle` e `desktop/package.json`):**
  - Sempre incremente `versionCode` (Android) e `stormusicVersionCode` (Desktop) em conjunto (inteiro estritamente crescente) e atualize `versionName` / `version` a cada atualização publicada.
  - Ao promover mudanças da branch `beta` para `phone-dist` (Estável), use um `versionCode` maior que o último publicado no Beta para que usuários que saírem do Beta migrem automaticamente no Android sem precisar reinstalar.
