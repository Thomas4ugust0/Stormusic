# Stormusic Android

Aplicativo autônomo para Android 8+ (ARM64). A interface abre a partir do APK, e o motor yt-dlp e QuickJS rodam no próprio app. Não é preciso instalar o Termux, iniciar um servidor local nem configurar um relay. Busca, streaming e novos downloads precisam de internet; a interface e as faixas completas já baixadas funcionam offline.

## Instalar e atualizar

1. Abra o APK pelo gerenciador de arquivos do Android e confirme no **Instalador de pacotes**. Se necessário, permita que o gerenciador instale APKs. Depois, abra **Stormusic** pelo ícone.
2. Para novas versões, abra **Biblioteca → Atualizações do Android → Ver versões no GitHub** e instale o APK assinado por cima do anterior. Não desinstale: o Android preserva os dados quando o pacote e a assinatura são os mesmos e o código de versão aumenta.
3. **Se estiver vindo do APK antigo com Termux (1.0.2 ou anterior):** antes de atualizar, abra a versão antiga e guarde o código em **Perfil → Transferir perfil entre navegador e Android**. A nova interface usa outro armazenamento WebView; cole o código na primeira tela ou no Perfil para restaurar preferências, curtidas e histórico. As cópias de áudio que já estavam no armazenamento privado do APK são aproveitadas. Áudios que só estavam no Termux precisam ser baixados novamente.

O link de versões é um canal para APKs publicados no GitHub, não um instalador automático. A interface e o extrator são atualizados juntos; o app não baixa nem executa código de atualização separadamente.

## Compilar

Requisitos no computador de compilação: JDK 17+, Python 3.14, Node 22.18+ com as dependências do projeto instaladas, Android SDK platform 35, build-tools 35.0.0, `make` e compilador C. No Linux, configure o Android NDK; se preferir compilar no Termux ARM64, use o Clang e o `aapt2` do Termux. Nenhuma dessas ferramentas é necessária para usar o APK.

Na raiz do repositório (Linux):
```sh
export ANDROID_HOME=/caminho/do/sdk
export ANDROID_NDK_HOME=/caminho/do/ndk
bash phone/build-android.sh
```

O script empacota a interface sem service worker, compila QuickJS a partir da versão e do SHA-256 fixados e gera `android/app/build/outputs/apk/debug/app-debug.apk`. Preserve `.android-tools/debug.keystore` para atualizar instalações de desenvolvimento.

Para distribuir uma versão, incremente `versionCode` e ajuste `versionName` em `android/app/build.gradle`. Configure `STORMUSIC_RELEASE_KEYSTORE` (caminho absoluto), `STORMUSIC_RELEASE_STORE_PASSWORD`, `STORMUSIC_RELEASE_KEY_ALIAS` e `STORMUSIC_RELEASE_KEY_PASSWORD` fora do repositório. Execute `bash phone/build-android.sh --release` e anexe o `app-release.apk` à release correspondente no GitHub. Guarde a chave em backup seguro e use-a em todas as próximas releases. APKs de release e debug com chaves diferentes não se atualizam entre si.

## Comportamento

- Media3 gerencia foco de áudio e pausa ao desconectar fones.
- A notificação oferece anterior, reproduzir/pausar, próxima, gostei e não gostei. Expanda o cartão de mídia para ver todas as ações; a disposição depende da versão do Android. Os votos usam os comandos personalizados da sessão, conforme a [implementação Media3](https://github.com/androidx/media/blob/1.5.1/libraries/session/src/main/java/androidx/media3/session/DefaultMediaNotificationProvider.java).
- Gostei alterna a curtida; não gostei salva a avaliação, remove as próximas faixas do mesmo artista da fila atual e avança. Os votos ficam no serviço e são sincronizados com perfil/curtidas quando a interface volta. Respostas antigas da interface não substituem avaliações mais novas da notificação.
- O botão anterior volta à faixa anterior disponível na fila; no app, sem faixa anterior ele reinicia a atual. Essa ação explícita permite revisitar uma faixa já ouvida. O filtro de repetição continua aplicado ao montar novas filas.
- Com internet, a interface pode acrescentar novas recomendações enquanto está ativa. Offline, o serviço completa a fila com os downloads elegíveis mesmo com a tela bloqueada. A reprodução termina quando acabam as faixas elegíveis.
- O histórico é medido e salvo pelo serviço, sincronizado com a interface na volta. Intervalo de repetição e IDs duplicados são verificados no serviço; filtros de gênero/artista/versões são aplicados pela interface antes do envio.
- Estado e posição são salvos a cada cinco segundos. Após reinício do processo, a fila é restaurada **pausada**.
- Fechar a interface não pausa o serviço. Um comando explícito de pausa continua prevalecendo sobre uma resposta de carregamento atrasada.
- Efeitos Web Audio aparecem apenas na versão web. No APK, o Media3 normaliza o volume por faixa e limita picos antes da saída, inclusive em downloads e no Android Auto. Quando a fonte não informa o nível da gravação, o player estima o volume durante a reprodução.
- A ponte aceita mensagens somente do frame principal da interface empacotada. O player usa IDs validados e só o motor nativo resolve as URLs de áudio.
- A biblioteca do Android mantém até 40 faixas completas, 64 MB por faixa e 512 MB no total. O serviço remove da biblioteca o arquivo das faixas que terminam de tocar. O app busca repor até atingir pelo menos 120 minutos disponíveis enquanto está aberto e conectado. Em **Baixadas**, é possível iniciar a fila ou excluir faixas. Arquivos parciais nunca tocam.

## Android Auto

O painel usa a interface de mídia do Android Auto. Ela mostra os controles de reprodução, a **Fila atual**, com a opção **Continuar ouvindo**, e as músicas **Baixadas**. A reprodução usa o mesmo player do celular e funciona com o Stormusic fechado ou com a tela bloqueada. Faixas baixadas podem tocar sem internet.

1. Para testar o APK de desenvolvimento, abra as configurações do **Android Auto** no celular. Toque em **Versão** para expandir os detalhes e toque dez vezes na seção de versão e permissões. Aceite a ativação e abra **⋮ → Configurações de desenvolvedor → Fontes desconhecidas**. Essa configuração é do Android Auto. [Instruções do Google](https://developer.android.com/training/cars/testing#real-vehicles)
2. Conecte o celular pelo **App-Connect** do Nivus 2025 e abra **Stormusic** no painel. Inicie uma faixa pelo app no celular para criar a fila, ou selecione uma faixa em **Baixadas** no painel. [Manual do Nivus 2025](https://www.vw.com.br/idhub/content/dam/onehub_pkw/importers/br/literatura-de-bordo/manual-nivus/my25/Manual_de_instrucoes_Nivus_2025.pdf)
3. Ative **Iniciar música automaticamente** nas configurações do Android Auto e deixe o Stormusic como último app de mídia usado. Na próxima conexão, o Stormusic tenta retomar a faixa e a posição salvas se o Android Auto enviar o comando de reprodução. Você também pode usar **Fila atual → Continuar ouvindo** no painel. [Retomada de reprodução no Android Auto](https://developer.android.com/training/cars/media/enable-playback)

## Validação pendente em aparelho

Compilação, assinatura, análise estática e testes de JS/DOM não comprovam comportamento com a tela bloqueada. Execute:

1. Sem Termux e sem servidor local, abrir o app, buscar uma música, iniciar o streaming e tocar pelo menos três faixas consecutivas com tela bloqueada.
2. Pausar, continuar, avançar e buscar posição; conferir os controles da notificação e do app.
   Expandir a notificação, curtir/descurtir e usar não gostei com a Activity fechada. Reabrir e conferir curtidas, histórico de gosto e faixa selecionada. Testar anterior e próxima também após o início de uma fila que estava vazia.
3. Sair da Activity e reabri-la; verificar faixa, posição, histórico e ausência de reprodução duplicada.
4. Desconectar fones e simular interrupção por outro app; verificar foco de áudio.
5. Encerrar e reabrir o processo; verificar restauração pausada.
6. Baixar duas faixas, ativar o modo avião e reabrir o app. Confirmar que a interface e a biblioteca abrem e as duas músicas podem tocar. Excluir uma faixa e verificar que ela não reaparece.
7. Instalar um APK de código de versão maior, assinado com a mesma chave, e conferir perfil, downloads e fila.
8. Validar layout em retrato, paisagem, teclado aberto, WebView atual e aparelho estreito.
9. Com o carro estacionado, testar a abertura do Stormusic no Android Auto, a fila, as faixas baixadas e os controles do painel. Deixar uma faixa tocar, desligar o carro e reconectar com a tela do celular bloqueada para verificar a retomada da faixa e da posição.

Para automatizar esses testes no próprio telefone, é necessária conexão ADB autorizada (depuração sem fio).

Nenhum aplicativo reproduz áudio com o aparelho realmente desligado ou sem bateria. Encerramento forçado pelo usuário e restrições do fabricante também impedem garantia absoluta. O serviço de mídia é o mecanismo Android adequado para reprodução com tela bloqueada: https://developer.android.com/media/media3/session/background-playback
