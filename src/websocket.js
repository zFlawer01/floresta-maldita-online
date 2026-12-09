// WebSocket do lado do servidor (RFC 6455), sem dependências. Só o que o jogo usa: texto,
// binário, ping, pong e fechamento. Cada mensagem tem um tamanho máximo.
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const OPCODE = Object.freeze({ CONTINUATION: 0, TEXT: 1, BINARY: 2, CLOSE: 8, PING: 9, PONG: 10 })
const CLOSE_PROTOCOL = 1002
const CLOSE_TOO_BIG = 1009
const CLOSE_TIMEOUT_MS = 5000

/** Aceita o pedido de upgrade. Devolve a conexão, ou null se o pedido não for um WebSocket válido. */
export function acceptWebSocket (req, socket, head, { maxPayload = 65536 } = {}) {
  const key = req.headers['sec-websocket-key']
  if (String(req.headers.upgrade).toLowerCase() !== 'websocket' || typeof key !== 'string' ||
      req.headers['sec-websocket-version'] !== '13') {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    return null
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64')
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`)
  // Atrás do Render, o IP real vem no primeiro endereço de X-Forwarded-For.
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim()
  const connection = new WsConnection(socket, forwarded || socket.remoteAddress || '', maxPayload)
  if (head && head.length > 0) connection.receive(head)
  return connection
}

export class WsConnection extends EventEmitter {
  constructor (socket, ip, maxPayload) {
    super()
    this.socket = socket
    this.ip = ip
    this.maxPayload = maxPayload
    this.buffer = Buffer.alloc(0)
    this.parts = []
    this.partsLength = 0
    this.partsOpcode = 0
    this.isClosing = false
    this.isClosed = false
    socket.setNoDelay(true)
    socket.on('data', (chunk) => this.receive(chunk))
    socket.on('close', () => this.#finish())
    socket.on('error', () => socket.destroy())
  }

  sendText (text) {
    this.#write(OPCODE.TEXT, Buffer.from(text))
  }

  sendBinary (data) {
    this.#write(OPCODE.BINARY, data)
  }

  /** Bytes ainda na fila de saída do socket. */
  get bufferedBytes () {
    return this.socket.writableLength
  }

  close (code = 1000) {
    if (this.isClosing || this.isClosed) return
    const payload = Buffer.alloc(2)
    payload.writeUInt16BE(code, 0)
    this.#write(OPCODE.CLOSE, payload)
    this.isClosing = true
    this.socket.end()
    // Do outro lado pode não haver ninguém para fechar: depois do prazo, o socket é destruído.
    setTimeout(() => this.socket.destroy(), CLOSE_TIMEOUT_MS).unref()
  }

  receive (chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    while (!this.isClosing) {
      const frame = this.#readFrame()
      if (frame === null) return
      this.#handle(frame)
    }
  }

  // Um quadro inteiro do começo do buffer, ou null se ainda faltam bytes.
  #readFrame () {
    const data = this.buffer
    if (data.length < 2) return null
    const fin = (data[0] & 0x80) !== 0
    const opcode = data[0] & 0x0f
    const masked = (data[1] & 0x80) !== 0
    let length = data[1] & 0x7f
    let offset = 2
    if (length === 126) {
      if (data.length < 4) return null
      length = data.readUInt16BE(2)
      offset = 4
    } else if (length === 127) {
      if (data.length < 10) return null
      const big = data.readBigUInt64BE(2)
      length = big > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(big)
      offset = 10
    }
    if (!masked) {
      this.close(CLOSE_PROTOCOL)
      return null
    }
    if (length > this.maxPayload) {
      this.close(CLOSE_TOO_BIG)
      return null
    }
    if (data.length < offset + 4 + length) return null
    const mask = data.subarray(offset, offset + 4)
    const payload = Buffer.from(data.subarray(offset + 4, offset + 4 + length))
    for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index & 3]
    this.buffer = data.subarray(offset + 4 + length)
    return { fin, opcode, payload }
  }

  #handle ({ fin, opcode, payload }) {
    switch (opcode) {
      case OPCODE.PING: return this.#write(OPCODE.PONG, payload)
      case OPCODE.PONG: return
      case OPCODE.CLOSE: return this.close(1000)
      case OPCODE.TEXT:
      case OPCODE.BINARY:
        if (this.parts.length > 0) return this.close(CLOSE_PROTOCOL)
        this.partsOpcode = opcode
        break
      case OPCODE.CONTINUATION:
        if (this.parts.length === 0) return this.close(CLOSE_PROTOCOL)
        break
      default:
        return this.close(CLOSE_PROTOCOL)
    }
    this.partsLength += payload.length
    if (this.partsLength > this.maxPayload) return this.close(CLOSE_TOO_BIG)
    this.parts.push(payload)
    if (!fin) return
    const message = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts)
    this.parts = []
    this.partsLength = 0
    if (this.partsOpcode === OPCODE.TEXT) this.emit('text', message.toString('utf8'))
    else this.emit('binary', message)
  }

  #write (opcode, payload) {
    if (this.isClosing || this.isClosed || this.socket.destroyed) return
    const length = payload.length
    let header
    if (length < 126) {
      header = Buffer.from([0x80 | opcode, length])
    } else if (length < 65536) {
      header = Buffer.alloc(4)
      header[1] = 126
      header.writeUInt16BE(length, 2)
    } else {
      header = Buffer.alloc(10)
      header[1] = 127
      header.writeBigUInt64BE(BigInt(length), 2)
    }
    header[0] = 0x80 | opcode
    this.socket.write(Buffer.concat([header, payload]))
  }

  #finish () {
    if (this.isClosed) return
    this.isClosed = true
    this.emit('close')
  }
}
