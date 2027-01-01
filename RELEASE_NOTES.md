# Notas da versão — Stormusic

## [1.5.0] — Som mais nítido, segundo plano confiável e proteção de rede
- **Downloads e sincronização do Spotify em segundo plano no Android:** novo serviço dedicado de segundo plano com notificação silenciosa de progresso que mantém downloads offline e a sincronização de playlists e curtidas do Spotify rodando mesmo com o app minimizado ou a tela bloqueada, gravando tudo de forma persistente e atualizando a interface automaticamente ao reabrir o app.
- **Proteção contra bloqueio temporário de rede (HTTP 403/429):** buscas no Explorar, rádio e fila agora falham rápido com aviso claro quando o YouTube limita temporariamente o IP, sem travar carregando por dezenas de segundos, sem colocar músicas válidas em quarentena por 7 dias e pausando lotes de download de forma limpa preservando a fila.
- **Qualidade máxima de áudio automática:** prioridade para o melhor stream de áudio disponível no Android e no Windows, sem compressão artificial de dinâmica e com processamento interno 64-bit / saída 32-bit Float no Android.
- **Modo Alto limpo e sem estalos:** limitador com rampa cossenoidal suave, soft-knee progressivo e auto-preamp que considera bandas vizinhas do equalizador — eliminando estalos sutis em trechos fortes no modo **Alto** e em perfis com graves reforçados.
- **Volume no padrão Spotify e guia interativo:** seletor deslizante em ordem intuitiva (**Original**, **Suave**, **Normal** e **Alto**), seletor estilizado de **Estilo de som**, opção **Som aberto nos fones** sem coloração tonal e modal **ⓘ** com 3 telas roláveis no celular.
- **Atualizador sem cache e detecção exata da versão instalada:** verificação em tempo real no GitHub sem atraso de cache, fim do aviso falso de atualização quando a build atual já está instalada e exibição do número da build na Biblioteca.

## [1.4.10] — Transferência de perfil confiável, rollback limpo e contagem offline corrigida
- **Geração de código sempre confiável:** corrigido o erro `"Perfil, curtidas ou histórico inválidos"` ao gerar o código de transferência — entradas antigas ou incompletas de metadados (`sub` ausente, duração nula, gêneros legados ou IDs malformados) agora são saneadas automaticamente na exportação sem perder seus dados.
- **Rollback completo em 1 passo:** importar um código de transferência agora pausa e limpa automaticamente a fila e o modelo de gosto do Spotify ativo, restaurando o perfil anterior de forma limpa.
- **Contador Offline correto no Perfil:** o card **Offline** do painel de perfil agora exibe a quantidade e o tamanho reais em MB das músicas baixadas no disco do Android (antes lia apenas o cache do navegador e mostrava `0 (0.0 MB)`).

## [1.4.9] — Extração resiliente do ZIP do Spotify, playlists completas e curtidas estáveis
- **Extrator de ZIP muito mais robusto:** adicionado suporte a ZIP64, ZIPs aninhados, caminhos com barra invertida, BOM UTF-8, validação CRC-32, isolamento de erros por arquivo e recuperação automática por cabeçalhos locais quando o pacote vier parcialmente truncado.
- **Zero perda de músicas e playlists na leitura do Spotify:** corrigido o descarte de faixas em outros alfabetos (cirílico, japonês, coreano, chinês e símbolos), preservados remixes/versões distintas, desambiguadas playlists com nomes repetidos (ex.: `Nome` e `Nome (2)`), suporte a arquivos locais/episódios musicais em playlists e leitura completa dos formatos atuais (`Follow.json` com `userIsFollowing`, `UserAttributes.json`, `Marquee.json` e `YourSoundCapsule.json`).
- **Fim da oscilação silenciosa nas Curtidas:** removido o limite de 500 músicas da fila e substituído o loop invisível por um coordenador único e persistente que exibe o total real importado, o progresso da fila e controles de pausar, retomar e tentar novamente.
- **Playlists do Spotify sincronizadas por completo:** a sincronização agora percorre todas as playlists importadas em segundo plano (priorizando a que você abrir, sem cancelar ao voltar), com buscas em cascata, reconhecimento contextual de versões *Ao Vivo*/*Instrumental*/*Remix*, retentativas com backoff e proteção para que falhas de rede não marquem faixas como não encontradas.

## [1.4.8] — Rádio dinâmica por música buscada e motor YouTube Music nativo
- **Rádio dinâmica fiel à música escolhida:** ao pesquisar e tocar uma música (no YouTube Music ou na busca da biblioteca), toda a fila "A seguir" passa a usar essa faixa como seed dinâmico — sem misturar gêneros ou faixas do Supermix — combinando músicas parecidas no mesmo subgênero e vibe, faixas similares do mesmo artista espaçadas com equilíbrio e artistas da mesma cena musical.
- **Evolução dinâmica da fila:** ao avançar na rádio, curtir uma faixa ou rejeitar um artista, a extensão infinita da fila se adapta mantendo o subgênero e a atmosfera da música escolhida, exibindo o cabeçalho da rádio dinâmica (com subgênero detectado) direto na aba "A seguir".
- **Motor de recomendações 4× mais rápido em todo o app:** busca de músicas relacionadas migrada para a API nativa do YouTube Music (com metadados estruturados de artista, álbum, ano, faixas relacionadas, artistas parecidos e filtro de subgênero), beneficiando tanto a rádio da busca quanto o Supermix — além de filtrar edições *slowed + reverb*, *sped up*, *nightcore* e *pot-pourri* das recomendações automáticas.
- **Reprodução imediata de músicas buscadas:** tocar uma música pesquisada inicia instantaneamente mesmo que já tenha sido ouvida recentemente, mantendo o intervalo anti-repetição ativo nas músicas recomendadas da fila.

## [1.4.7] — Supermix fiel aos artistas do onboarding
- **Artistas do onboarding no centro do Supermix:** ao concluir ou refazer o onboarding, o plano anterior é limpo e um novo Supermix é gerado imediatamente com prioridade para todos os artistas escolhidos (até 6 artistas resolvidos e rotacionados diariamente, sem serem ofuscados pelo catálogo genérico fixo).
- **Faixas diretas + proximidade musical sem monopólio:** o gerador agora combina faixas de estúdio dos seus artistas escolhidos (preservando os resultados da busca de cada artista) com descobertas próximas do rádio do YouTube Music, mantendo o limite anti-monopólio por artista e o filtro anti-plateia.
- **Reconhecimento de canais oficiais e ordem preservada:** artistas escolhidos no onboarding passam a casar corretamente com canais `- Topic`, `VEVO` e `Official`, e o preenchimento offline no Android não reordena mais o Supermix por duração nem joga músicas antigas/longas para o topo.

## [1.4.6] — Correção de travamentos e resposta instantânea na reprodução
- **Fim do congelamento ao tocar músicas:** eliminado o loop de sincronização por segundo entre o serviço Android e a interface que sobrecarregava a thread principal com recompilação de regex e filtragem repetitiva da fila durante a reprodução.
- **Comunicação nativa ultra-leve:** snapshots incrementais (delta) e envio direto via `WebMessage` reduzem em até 1000× o tráfego de dados entre o player Android e a interface, com persistência agrupada e sem bloqueio ao pressionar play, pausar, pular ou curtir.
- **Prioridade total para a música atual:** o motor de áudio Android agora dá prioridade à resolução da faixa que você tocou, pausando extrações de downloads em segundo plano até o áudio iniciar.
- **Interface mais fluida e responsiva:** barra de progresso isolada sem re-renderizar a tela toda a cada segundo, gesto de deslizar o player em 60/120fps, caches em memória para curtidas/políticas e remoção de efeitos de blur pesados na rolagem do Android WebView.

## [1.4.5] — Downloads muito mais rápidos, anti-repetição corrigido e botões de curtir maiores
- **Downloads acelerados e estáveis:** envio automático de `Range` HTTP para evitar o limite de ~30 KB/s do YouTube, downloads simultâneos em paralelo (2 faixas por vez), retomada automática de arquivos parciais em quedas de rede e cascata de extração corrigida para eliminar falhas repetidas em retentativas.
- **Anti-repetição corrigido em todas as camadas:** resolvido o bug que permitia tocar duas versões da mesma música seguidas (como `"Espresso"` e `"Sabrina Carpenter - Espresso (Official Video)"`), sincronização imediata do intervalo de não repetição e do histórico entre a interface e o serviço Android, além de poda automática em tempo real de duplicatas na fila e nas baixadas offline.
- **Botões de Gostei e Não gostei maiores:** ícones e áreas de toque ampliados no miniplayer flutuante e no player em tela cheia para facilitar o uso com uma mão.

## [1.4.4] — Migração do Spotify, Playlists completas, busca de artistas e anti-repetição reforçado
- Migração completa do Spotify: importe o pacote oficial ("Baixe seus dados" em .zip ou .json, Dados da conta e Histórico ampliado) para calibrar recomendações do Supermix com o seu gosto e mesclar sua biblioteca direto nas Curtidas, ou traga playlists públicas instantaneamente por link (`open.spotify.com/playlist/...`).
- Nova aba dedicada **Playlists** no lugar de Amostras: concentra Supermix, Músicas baixadas, Curtidas, playlists criadas e playlists migradas do Spotify, com busca integrada dentro da própria playlist para adicionar músicas com um toque.
- Busca livre e dedicada de artistas no Onboarding (YouTube Music + Deezer) com equilíbrio anti-monopólio para manter o Supermix variado e fiel ao seu gosto.
- Metadados completos nas buscas do YouTube Music (eliminando "Desconhecido" e o rótulo repetitivo "• Música"), cabeçalho com nome Stormusic em branco e foco limpo sem borda vermelha nos campos de busca.
- Reforço no intervalo anti-repetição do Supermix: agora bloqueia também versões alternativas/remasterizadas da mesma música com ID diferente, aposenta faixas puladas dos downloads automáticos e prioriza faixas inéditas ao atualizar o Supermix.

## [1.4.3] — Busca dentro de playlists e refinamento de interface
- Busca integrada diretamente dentro de cada playlist: pesquise músicas sem sair da playlist e adicione ou remova faixas com um toque.
- No Onboarding, pressionar Enter ao pesquisar um artista agora recolhe o teclado e exibe os artistas encontrados para seleção, sem adicionar texto digitado automaticamente.
- Removida a borda vermelha retangular ao focar campos de busca para manter a estética limpa do app.
- Correção automática do artista em faixas antigas que ainda estavam salvas em cache como "Desconhecido".

## [1.4.2] — Busca dedicada de artistas, metadados completos e ajuste visual
- Busca dedicada de artistas e bandas no Onboarding (YouTube Music + fallback Deezer): agora encontrar qualquer artista — de grandes bandas como AC/DC e Twenty One Pilots até artistas independentes menores — exibe foto oficial, nome correto e funciona mesmo sem pontuação exata.
- Busca de músicas migrada para metadados estruturados do YouTube Music, eliminando a exibição de "Desconhecido" e trazendo nome real do artista, álbum e duração correta (com extração inteligente também no rádio e ao resolver faixas).
- Nome "Stormusic" no cabeçalho ajustado para exibição inteiramente em branco.

## [1.4.1] — Aba Playlists dedicada, busca livre de artistas no onboarding e correções
- Nova aba **Playlists** no lugar de Amostras: reúne em um só lugar o **Supermix**, **Músicas baixadas**, **Curtidas**, suas playlists criadas e playlists migradas do Spotify — deixando a aba **Biblioteca** limpa e focada em preferências, perfil musical, áudio e atualizações.
- Busca livre de artistas no Onboarding: pesquise e adicione qualquer artista (ex.: Bon Jovi, Djavan…) além das sugestões por gênero; o algoritmo usa seus artistas escolhidos para guiar a proximidade musical do Supermix com limite anti-monopólio (sem inundar a fila com um único artista).
- Corrigido o transbordamento do seletor de abas no modal **Importar do Spotify** em telas estreitas.
- Importação do pacote oficial do Spotify (.zip / .json) e links de playlists públicas, com mesclagem direta nas Curtidas e seletor nativo de arquivos no Android.

## [1.4.0] — Migração do Spotify e Playlists
- Importação do pacote oficial do Spotify ("Baixe seus dados" em .zip ou .json, incluindo Dados da conta e Histórico ampliado): o Stormusic analisa histórico, artistas seguidos, buscas, inferências e faixas curtidas para calibrar o Supermix com o seu gosto desde o primeiro minuto.
- Importação instantânea de playlists públicas do Spotify por link (`open.spotify.com/playlist/...`), sem precisar esperar o pacote de dados.
- Sistema completo de Playlists na Biblioteca e no Início: crie, renomeie, reorganize, exclua (com Desfazer), salve músicas direto do player ou da busca e ouça suas playlists em sequência ou no modo aleatório.
- Músicas salvas em "Sua Biblioteca" do Spotify são mescladas diretamente nas Curtidas do Stormusic, com sincronização inteligente de faixas em segundo plano e sob demanda ao tocar.
- Seletor nativo de arquivos habilitado no app Android para importar arquivos .zip e .json diretamente do aparelho.

## [1.3.3] — Filtro anti-plateia e validador de faixas mais rápido
- Detecção aprimorada de faixas ao vivo e com plateia: o app agora filtra apresentações com público batendo palma, cantando junto, falas por cima, DVDs, podcasts e reações em todas as camadas (busca, Supermix, playlists de gênero, plano diário e validação de metadados completos), priorizando versões de estúdio oficiais.
- Validador de faixas muito mais ágil: timeouts mais curtos, clientes rápidos priorizados antes do fallback lento, reutilização do extrator, pré-validação paralela das próximas faixas e troca imediata para a próxima música válida sem repetições desnecessárias.

## [1.3.2] — Atualizações automáticas no Android e Windows
- Detecção automática de novas versões ao abrir o Stormusic (e em segundo plano), exibindo o aviso de atualização e as notas da versão sem precisar verificar manualmente.
- Suporte completo a atualizações diretas no app Desktop (Windows) com verificação SHA-256, troca automática do executável portátil e toggle Estável/Beta nas duas direções.
- Restauração completa de todas as músicas curtidas e quarentena segura apenas para falhas permanentes.
- Rework completo do player: reprodução contínua com retry silencioso, cascata multi-cliente e pré-aquecimento em segundo plano.

## [1.3.1] — Restauração completa de Curtidas & quarentena mais segura
- Restaurada a exibição de todas as músicas curtidas (curtidas nunca mais são ocultadas por exclusão de downloads offline ou quarentena temporária).
- Quarentena no Android agora só marca faixas como indisponíveis em falhas permanentes confirmadas, evitando falsos positivos por oscilação de rede.
- Votos explícitos de curtida/descurtida são preservados permanentemente mesmo quando o histórico de reprodução ultrapassa 3.000 eventos.

## [1.3.0] — Rework do Player & Atualizações no App
- Reprodução contínua sem interrupções: faixas com erro transitório são re-resolvidas silenciosamente e faixas permanentemente indisponíveis são removidas da fila e colocadas em quarentena automaticamente.
- Extração multi-cliente mais resiliente (cascata automática entre clientes compatíveis) e pré-aquecimento em segundo plano para resposta mais rápida ao tocar nas músicas.
- Filtragem completa em todas as listas (Supermix, Busca, Curtidas, Gêneros e Baixadas) para não exibir músicas quebradas ao usuário.
- Atualizações diretas dentro do app com notas da versão (patch notes) e opção para escolher entre o canal Estável (padrão) e o canal Beta nas configurações da Biblioteca.
- Correção de travamentos em buffering infinito, retomada ao fim da fila e continuação automática ao tocar faixas baixadas.
