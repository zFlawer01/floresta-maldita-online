# Floresta Maldita — servidor de salas

Servidor das partidas online do Floresta Maldita.

- Guarda a lista de salas públicas e os códigos das salas privadas.
- Apresenta os computadores dos jogadores, para que o jogo vá direto entre eles (WebRTC).
- Se a conexão direta falhar, repassa os pacotes daquele jogador.
- Não grava nada em disco. Os registros só têm contagens.

Roda no Render, no plano grátis (`render.yaml`). Não tem dependências: só Node 22 ou mais novo.

```
npm test
npm start
```

O download do jogo e as instruções para jogar ficam na página de Releases deste repositório.
