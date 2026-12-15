# Floresta Maldita — partida online

Jogo de terror cooperativo para até 4 jogadores. Este repositório tem o servidor de salas da
partida online. O jogo pronto para Windows fica na página de Releases.

## Baixar e jogar

1. Baixe [FlorestaMaldita-windows.zip](https://github.com/zFlawer01/floresta-maldita-online/releases/download/v0.9.3-rc.5/FlorestaMaldita-windows.zip), da prévia v0.9.3-rc.5.
2. Extraia o zip numa pasta sua, por exemplo em Documentos. Não abra o jogo de dentro do zip.
3. Abra `FlorestaMaldita.exe` na pasta extraída.
4. Se o Windows mostrar "O Windows protegeu o computador", clique em **Mais informações** e
   depois em **Executar assim mesmo**. O aviso aparece porque o jogo não tem assinatura paga.

Para usar **AMD FSR 3.1** em um PC compatível, abra **Floresta Maldita - DirectX 12.cmd** na pasta extraída. Em **Configurações → Vídeo → Ampliação do 3D**, escolha o filtro e o nível. No modo Compatibilidade, use **Escala simples**. O **F3** mostra o filtro em uso.

Todos na sala precisam da mesma versão do jogo. Quando sair uma versão nova, baixe de novo.

## Criar e entrar numa sala

No menu, abra **Multijogador** e fique na aba **Online**.

- **Criar:** escolha o nome da sala, marque **Privada** ou **Pública** e clique em
  **Criar sala e entrar**.
  - Sala privada: só entra quem tem o código. O código aparece na tela e na pausa (Esc), com
    o botão **Copiar código**. Mande o código para os amigos.
  - Sala pública: aparece na lista **Salas públicas** de todo mundo.
- **Entrar:** digite o código e clique em **Entrar**, ou clique numa sala da lista.
- Quem criou a sala pode tirar um jogador pela pausa, no botão **Expulsar**. Quem foi expulso
  não volta para aquela sala.

A primeira conexão depois de uns 15 minutos sem ninguém jogando demora cerca de 1 minuto: o
servidor grátis está acordando. O jogo espera sozinho.

A aba **Rede local / IP** continua funcionando para jogar na mesma rede ou com porta aberta no
roteador.

## Privacidade

- O servidor de salas não grava nada em disco. Os registros só têm contagens.
- Quem está na mesma sala pode ver o seu endereço IP: a conexão direta precisa dele, e ele é
  trocado antes de o jogo saber se ela vai dar certo. Numa sala pública isso inclui
  desconhecidos. Para jogar com amigos, prefira a sala privada.
- Se a conexão direta falhar, a partida passa pelo servidor, que repassa os pacotes sem
  guardar nada.

## O servidor

- Guarda a lista de salas públicas e os códigos das salas privadas.
- Apresenta os computadores dos jogadores, para que o jogo vá direto entre eles (WebRTC).
- Se a conexão direta falhar, repassa os pacotes daquele jogador.

Roda no Render, no plano grátis (`render.yaml`). Não tem dependências: só Node 22 ou mais novo.

```
npm test
npm start
```

O jogo usa o endereço do Render que vem dentro dele. Para trocar de servidor sem exportar o jogo
de novo, coloque um arquivo `servidor.txt` ao lado do `FlorestaMaldita.exe` com o endereço do
serviço, por exemplo `https://nome-do-servico.onrender.com`.
