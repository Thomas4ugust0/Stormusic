# Revamp em andamento — 05/11/2026

**Atualização de 21/11/2026:** a versão Android 1.1.0 substitui a arquitetura Termux descrita neste histórico. Interface, extrator e biblioteca ficam no APK, e novas versões podem ser instaladas por cima com a mesma assinatura. Consulte [android/README.md](android/README.md) para instalação, migração e compilação.

## Interface e controles implementados

- Títulos por tela, superfícies e navegação ativa, largura adaptável até 760 px, foco visível e movimento reduzido.
- Linhas de músicas e coleções acessíveis por teclado; rótulos em busca, transporte, curtidas e posição. Botão de pausa corresponde à intenção também durante buffering.
- Player rolável em telas baixas e capa limitada à área disponível.
- Onboarding descarta subgêneros e artistas quando seu gênero é removido.
- Letra consultada no LRCLIB, com carregamento, ausência, erro, retry e cancelamento ao trocar de faixa. Consulta real retornou HTTP 200, letra e CORS permissivo para a origem local. Não há sincronização de versos.
- Efeitos de áudio são aplicados durante a reprodução, preservando posição e player. Removido o reload que interrompia a música ao ativar/desativar efeitos.
- Em segundo plano, o player web conclui a sobreposição atual e evita iniciar outra dependente de timers JavaScript.

## Player Android

Implementado em `android/`, usando Media3 `MediaSessionService`, controle pela interface existente e fila autônoma. APK de desenvolvimento em `android/app/build/outputs/apk/debug/app-debug.apk`. Compilação reproduzível: `bash phone/build-android.sh`; requisitos e limitações em [android/README.md](android/README.md).

O serviço gerencia áudio, avanço de fila, foco de áudio, pausa ao desconectar fones, wake lock de reprodução e controles de mídia. Salva fila/posição e histórico; restaura pausado após reinício do processo. A interface recupera estado e histórico sem reiniciar a faixa. Respostas antigas não substituem a seleção atual; pausa durante carregamento vence respostas atrasadas. Desmontar a interface não envia pausa.

A ponte aceita apenas o frame principal da origem local exata. O serviço constrói URLs de áudio a partir de IDs validados. O APK oferece diálogos nativos de confirmação e respeita os espaços das barras de sistema. Opções exclusivas do player web não aparecem como controles inoperantes no APK.

Na versão Android 1.0.2, a notificação inclui gostei/não gostei e libera anterior/próxima conforme a fila muda. Os comandos permitidos usam o conjunto estático da sessão e a disponibilidade dinâmica do player, para que uma conexão iniciada com fila vazia não bloqueie os botões depois. Avaliações persistem no serviço, com revisões para rejeitar sincronização atrasada; a interface importa cada mudança uma vez. Não gostei avança e remove futuras faixas do mesmo artista da fila atual. Anterior é uma ação explícita para revisitar uma faixa da fila.

O Android agora copia downloads completos para armazenamento privado (até 40 faixas/512 MB), com gravação temporária e publicação atômica. Cancelar não bloqueia os controles; arquivos parciais são descartados. Faixas copiadas podem ser lidas sem o motor, enquanto novas faixas e carregamento da interface ainda dependem dele.

Transferência de perfil, curtidas e histórico por código disponível no Perfil e no onboarding. Validação antes da escrita, confirmação, backup anterior e reversão em caso de erro de armazenamento.

## Evidências

- Etapa anterior: 16 testes unitários JS, 42 testes de servidor/DOM e 2 testes JVM Android passaram.
- Etapa da notificação (1.0.2): 16 testes unitários JS, 6 testes de DOM web/nativo e 5 testes JVM Android passaram. Build web, APK e assinatura verificados. Lint Android: 0 erros e 11 avisos, incluindo os recursos do ícone adicionados na 1.0.1. Os testes de avaliações cobrem alternância, reinício do serviço, rejeição de escrita atrasada e lote inválido sem aplicação parcial; o DOM cobre importação única, sincronização e envio de anterior/próxima ao serviço.
- Transferência de perfil testada para preservação de curtidas/histórico, rejeição de dados inválidos, exclusão de dados alheios ao perfil e reversão após falha parcial de armazenamento.
- Testes unitários do player web verificam respostas antigas, pausa, troca preparada, transição em segundo plano e ajuste de efeitos sem interrupção.
- Testes da ponte nativa verificam fila, transições autônomas simuladas, respostas antigas, pausa durante carregamento e fechamento da interface sem pausar.
- Teste de DOM nativo restaura faixa e histórico simulados sem criar áudio HTML; avança conforme o serviço e testa pausa/fechamento.
- Testes de DOM web cobrem reprodução offline, repetição, exclusões, downloads e letras com falha/retry/404.
- TypeScript e build web foram executados. APK compilado; verificações finais de assinatura/lint registradas na execução desta sessão.
- Testes JVM Android passaram para cópia completa, rejeição de áudio parcial/live, exclusão, leitura com servidor parado e cancelamento durante transferência. `assembleDebug` e `lintDebug` concluíram com sucesso.
- `adb devices -l` retornou lista vazia. Foi solicitada conexão de depuração sem fio para testes reais.

Esses testes usam áudio/serviço simulados. Compilação e análise estática não comprovam reprodução ininterrupta no aparelho.

## Auditoria ainda aberta

| Requisito | Evidência atual | Falta |
| --- | --- | --- |
| Revamp visual | CSS/componentes e build | Inspeção renderizada no celular e validação em paisagem/teclado aberto |
| Todos os controles funcionais | Handlers conectados; testes de fluxos principais | Percorrer onboarding, perfil, busca, amostras, fila, áudio, instalação e atualização no navegador/aparelho |
| Reprodução com tela bloqueada | Serviço Android e fila nativa compilados; simulação da ponte | Instalar APK e escutar pelo menos três faixas, testar notificação, fones, foco, saída/retorno e reinício |
| Continuidade além da interface | Serviço mantém fila sem JS | Reposição automática nativa após esgotar a fila; testar reprodução das cópias com Termux parado |
| Preservar preferências ao mudar de app | Transferência por código implementada com validação e backup | Testar copiar/colar entre Chrome e WebView no aparelho |

O supervisor Termux reinicia o servidor e solicita wake lock, mas não é dono do áudio do navegador. O APK depende do motor Termux para faixas ainda não copiadas e para carregar a interface. As cópias privadas permitem ler áudio já sincronizado mesmo com o servidor parado; reprodução real ainda precisa de validação no aparelho. Efeitos Web Audio não foram portados para o serviço nativo.

Aparelho realmente desligado ou sem bateria não reproduz áudio. Também não existe garantia absoluta contra encerramento forçado e restrições do fabricante. A solução implementada usa o mecanismo Android para tela bloqueada: https://developer.android.com/media/media3/session/background-playback

O objetivo continua ativo; a auditoria acima ainda não comprova conclusão integral.
