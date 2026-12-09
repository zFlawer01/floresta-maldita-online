// Servidor de salas do Floresta Maldita: HTTP para saúde e lista, WebSocket em /ws.
import http from 'node:http'
import { pathToFileURL } from 'node:url'
import { Lobby } from './src/lobby.js'
import { acceptWebSocket } from './src/websocket.js'

const MAX_FRAME = 65536
const STATS_MINUTES = 10

export function createServer ({ lobby = new Lobby() } = {}) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    if (req.method === 'GET' && url.pathname === '/health') {
      return reply(res, 200, { ok: true, ...lobby.stats() })
    }
    if (req.method === 'GET' && url.pathname === '/rooms') {
      return reply(res, 200, { rooms: lobby.listPublic(url.searchParams.get('v') ?? '') })
    }
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
      return res.end('Floresta Maldita: servidor de salas.\n')
    }
    reply(res, 404, { ok: false })
  })
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url, 'http://localhost').pathname !== '/ws') {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
      return
    }
    const connection = acceptWebSocket(req, socket, head, { maxPayload: MAX_FRAME })
    if (connection !== null) lobby.attach(connection)
  })
  return server
}

function reply (res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lobby = new Lobby()
  const port = Number(process.env.PORT) || 10000
  createServer({ lobby }).listen(port, () => console.log(`Servidor de salas na porta ${port}.`))
  // Só contagens: nada de IPs, nomes ou códigos.
  setInterval(() => console.log('Estado:', JSON.stringify(lobby.stats())), STATS_MINUTES * 60_000).unref()
}
