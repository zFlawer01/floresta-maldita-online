import { test } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from '../index.js'

const V = '0.9.1/3'

async function start () {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  return { server, port, base: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}/ws` }
}

function nextMessage (socket) {
  return new Promise((resolve, reject) => {
    socket.addEventListener('message', (event) => resolve(JSON.parse(event.data)), { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
}

// Abre o WebSocket à mão, para mandar quadros que o cliente do Node não manda.
async function rawSocket (port) {
  const socket = net.connect(port, '127.0.0.1')
  await once(socket, 'connect')
  const key = randomBytes(16).toString('base64')
  socket.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`)
  const chunks = []
  socket.on('data', (chunk) => chunks.push(chunk))
  const read = () => Buffer.concat(chunks)
  while (!read().includes('\r\n\r\n')) await once(socket, 'data')
  return { socket, read, headerLength: read().indexOf('\r\n\r\n') + 4 }
}

function maskedFrame (opcode, payload, fin = true) {
  const mask = randomBytes(4)
  const length = payload.length
  const header = length < 126 ? Buffer.from([0, 0x80 | length]) : length < 65536 ? Buffer.alloc(4) : Buffer.alloc(10)
  if (length >= 126 && length < 65536) { header[1] = 0x80 | 126; header.writeUInt16BE(length, 2) }
  if (length >= 65536) { header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(length), 2) }
  header[0] = (fin ? 0x80 : 0) | opcode
  const body = Buffer.from(payload)
  for (let index = 0; index < body.length; index++) body[index] ^= mask[index % 4]
  return Buffer.concat([header, mask, body])
}

test('abre /ws, troca host e room', async (t) => {
  const { server, ws } = await start()
  t.after(() => server.close())
  const socket = new WebSocket(ws)
  await once(socket, 'open')
  const reply = nextMessage(socket)
  socket.send(JSON.stringify({ t: 'host', v: V, name: 'A', public: true }))
  const room = await reply
  assert.equal(room.t, 'room')
  assert.equal(room.code.length, 6)
  socket.close()
})

test('mensagem fragmentada é juntada', async (t) => {
  const { server, port } = await start()
  t.after(() => server.close())
  const { socket, read, headerLength } = await rawSocket(port)
  t.after(() => socket.destroy())
  const text = Buffer.from(JSON.stringify({ t: 'ping' }))
  socket.write(maskedFrame(1, text.subarray(0, 5), false))
  socket.write(maskedFrame(0, text.subarray(5), true))
  while (read().length < headerLength + 2) await once(socket, 'data')
  const frame = read().subarray(headerLength)
  assert.equal(frame[0], 0x81)
  assert.deepEqual(JSON.parse(frame.subarray(2, 2 + frame[1]).toString()), { t: 'pong' })
})

test('quadro acima de 64 KB fecha com 1009', async (t) => {
  const { server, port } = await start()
  t.after(() => server.close())
  const { socket, read, headerLength } = await rawSocket(port)
  t.after(() => socket.destroy())
  socket.write(maskedFrame(2, Buffer.alloc(65537)))
  while (read().length < headerLength + 4) await once(socket, 'data')
  const frame = read().subarray(headerLength)
  assert.equal(frame[0], 0x88)
  assert.equal(frame.readUInt16BE(2), 1009)
})

test('quadro sem máscara fecha com 1002', async (t) => {
  const { server, port } = await start()
  t.after(() => server.close())
  const { socket, read, headerLength } = await rawSocket(port)
  t.after(() => socket.destroy())
  socket.write(Buffer.from([0x81, 2, 0x7b, 0x7d]))
  while (read().length < headerLength + 4) await once(socket, 'data')
  assert.equal(read().subarray(headerLength).readUInt16BE(2), 1002)
})

test('ping de controle recebe pong com os mesmos dados', async (t) => {
  const { server, port } = await start()
  t.after(() => server.close())
  const { socket, read, headerLength } = await rawSocket(port)
  t.after(() => socket.destroy())
  socket.write(maskedFrame(9, Buffer.from('oi')))
  while (read().length < headerLength + 4) await once(socket, 'data')
  const frame = read().subarray(headerLength)
  assert.equal(frame[0], 0x8a)
  assert.equal(frame.subarray(2, 4).toString(), 'oi')
})

test('GET /health e GET /rooms respondem JSON', async (t) => {
  const { server, base, ws } = await start()
  t.after(() => server.close())
  const socket = new WebSocket(ws)
  await once(socket, 'open')
  const reply = nextMessage(socket)
  socket.send(JSON.stringify({ t: 'host', v: V, name: 'Publica', public: true }))
  await reply
  const health = await (await fetch(`${base}/health`)).json()
  assert.equal(health.ok, true)
  assert.equal(health.rooms, 1)
  const rooms = await (await fetch(`${base}/rooms?v=${encodeURIComponent(V)}`)).json()
  assert.equal(rooms.rooms[0].name, 'Publica')
  socket.close()
})

test('caminho desconhecido dá 404', async (t) => {
  const { server, base } = await start()
  t.after(() => server.close())
  assert.equal((await fetch(`${base}/nada`)).status, 404)
})

test('URL inválida na linha HTTP não derruba o servidor', async (t) => {
  const { server, port, base } = await start()
  t.after(() => server.close())
  for (const extra of ['', 'Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n']) {
    const socket = net.connect(port, '127.0.0.1')
    await once(socket, 'connect')
    socket.on('data', () => {})
    socket.write(`GET http://[ HTTP/1.1\r\nHost: x\r\n${extra}\r\n`)
    await once(socket, 'close')
  }
  assert.equal((await fetch(`${base}/health`)).status, 200)
})
