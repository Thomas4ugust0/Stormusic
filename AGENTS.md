# Atualizações do Stormusic no Android

## Publicação e entrega de atualizações (somente via GitHub)
- **Não** compile nem abra o instalador manual de APK pelo Termux (`phone/install-android.sh`).
- O procedimento correto é commitar e enviar (`git push`) as alterações para o GitHub na branch adequada (`beta` ou `phone-dist`), deixando o workflow do GitHub Actions gerar e publicar a atualização diretamente para o atualizador interno do app.

## Canais de lançamento e Patch Notes (obrigatório)
- **Branches de distribuição:**
  - `phone-dist` (padrão): canal **Estável** (`channel-stable`) — funcionalidades consolidadas. Ao atualizar a `phone-dist`, leve também para a `main` quando solicitado.
  - `beta`: canal **Beta** (`channel-beta`) — novidades e testes para quem ativar o toggle **Receber atualizações Beta** no app.
- **Resumo obrigatório de cada atualização (`RELEASE_NOTES.md`):**
  - Antes de commitar/publicar qualquer atualização nas branches `phone-dist` ou `beta`, adicione uma nova seção no topo de `RELEASE_NOTES.md` no formato `## [X.Y.Z] — Título curto` com itens objetivos (`- ...`) em português claro para o usuário final.
  - O workflow `.github/workflows/android-release.yml` lê automaticamente o bloco mais recente de `RELEASE_NOTES.md` para preencher as **patch notes** exibidas dentro do app e na release do GitHub.
- **Versionamento sincronizado (`android/app/build.gradle` e `desktop/package.json`):**
  - Sempre incremente `versionCode` (Android) e `stormusicVersionCode` (Desktop) em conjunto (inteiro estritamente crescente) e atualize `versionName` / `version` a cada atualização publicada.
  - Ao promover mudanças da branch `beta` para `phone-dist` (Estável), use um `versionCode` maior que o último publicado no Beta para que usuários que saírem do Beta migrem automaticamente no Android sem precisar reinstalar.

## Padrão de UI/UX e skills obrigatórias
- Antes de criar, redesenhar ou alterar qualquer interface do Stormusic, **sempre leia e aplique ao menos uma** das skills de design/craft disponíveis: `anti-ai-slop-craft`, `design-taste-frontend` (`taste-skill`), `impeccable` ou `ui-ux-pro-max`.
- **Clareza para o usuário final:** evite jargão técnico na interface (ex.: `LUFS`, `Hz`, `dBTP`, `kbps`, `32-bit Float`, `Crossfeed BS2B`, `Auto-preamp`), elimine textos explicativos desnecessários, badges decorativos e ruído visual; mantenha Biblioteca, Player e demais telas limpas, diretas e intencionais.
