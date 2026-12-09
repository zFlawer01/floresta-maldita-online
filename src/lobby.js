// Salas do Floresta Maldita. O Host de cada sala é o peer 1 e decide o jogo; o servidor só
// lista salas, encaminha a sinalização WebRTC entre o Host e cada cliente e, quando a conexão
// direta falha, repassa os pacotes daquele par. Nada vai para o disco.
import { randomInt as cryptoRandomInt } from 'node:crypto'
import { makeCode, normalizeCode } from './codes.js'

export const DEFAULT_LIMITS = Object.freeze({
  maxRooms: 200,
  maxPlayers: 4,
  maxText: 16384,
  maxRelayFrame: 65536,
  joinsPerMinute: 20,
  relayBytesPerSecond: 65536,
  relayBudgetBytes: 3 * 1024 ** 3,
  nameMax: 24,
  maxListed: 50,
  // Depois de expulsar: tempo para o aviso chegar antes de a conexão fechar.
  kickCloseMs: 1000,
  // Sem mensagem por este tempo (o jogo manda ping a cada 20 s), a conexão caiu sem avisar.
  idleMs: 60_000,
  // Fila de saída do destino do repasse: acima de slow perde o não confiável; acima de max, fecha.
  slowBufferedBytes: 256 * 1024,
  maxBufferedBytes: 4 * 1024 ** 2,
})

const HOST_PEER = 1
const MAX_PEER = 2 ** 31
const RELAY_HEADER = 6
const RELIABLE = 2
const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'
const ID_LENGTH = 10
const MINUTE_MS = 60_000
const SECOND_MS = 1000
const DEFAULT_NAME = 'Sala'
// Letras, marcas, números, pontuação e espaços. Sem controle nem emoji, que a fonte do jogo não tem.
const NAME_CHARACTER = /[\p{L}\p{M}\p{N}\p{P}\p{Zs}]/u

function later (callback, ms) {
  setTimeout(callback, ms).unref()
}

export class Lobby {
  constructor ({ now = Date.now, randomInt = cryptoRandomInt, limits = DEFAULT_LIMITS, schedule = later } = {}) {
    this.now = now
    this.randomInt = randomInt
    this.schedule = schedule
    this.limits = { ...DEFAULT_LIMITS, ...limits }
    this.rooms = new Map() // código -> sala
    this.roomsById = new Map()
    this.joins = new Map() // ip -> horários das tentativas de entrar
    this.connections = 0
    this.relayBytes = 0
    this.clients = new Set()
  }

  /** Começa a atender uma conexão: `ip`, `sendText`, `sendBinary`, `close` e eventos `text`, `binary`, `close`. */
  attach (conn) {
    const client = { conn, room: null, peer: 0, lastSeen: this.now() }
    this.connections++
    this.clients.add(client)
    conn.on('text', (text) => this.#onText(client, text))
    conn.on('binary', (data) => this.#onBinary(client, data))
    conn.on('close', () => {
      this.connections--
      this.clients.delete(client)
      this.#leave(client)
    })
  }

  /** Salas públicas abertas, com vaga e da mesma versão. */
  listPublic (version) {
    const found = []
    for (const room of this.rooms.values()) {
      if (room.public && room.open && room.version === version && this.#players(room) < this.limits.maxPlayers) {
        found.push({ id: room.id, name: room.name, players: this.#players(room), max: this.limits.maxPlayers })
      }
    }
    return found.reverse().slice(0, this.limits.maxListed)
  }

  /** Fecha quem ficou calado além de `idleMs`: tira da sala na hora, como no Expulsar. */
  sweep () {
    const now = this.now()
    for (const client of this.clients) {
      if (now - client.lastSeen > this.limits.idleMs) {
        this.#leave(client)
        client.conn.close(1001)
      }
    }
  }

  stats () {
    return { rooms: this.rooms.size, connections: this.connections, relayBytes: this.relayBytes }
  }

  #onText (client, text) {
    client.lastSeen = this.now()
    let message = null
    if (typeof text === 'string' && text.length <= this.limits.maxText) {
      try {
        message = JSON.parse(text)
      } catch {
        message = null
      }
    }
    if (message === null || typeof message !== 'object' || Array.isArray(message)) {
      this.#error(client, 'bad')
      return
    }
    try {
      this.#dispatch(client, message)
    } catch {
      // Mensagem com formato inesperado: responde e segue; o servidor não pode cair por ela.
      this.#error(client, 'bad')
    }
  }

  #dispatch (client, message) {
    switch (message.t) {
      case 'ping': return this.#send(client, { t: 'pong' })
      case 'host': return this.#host(client, message)
      case 'join': return this.#join(client, message)
      case 'list': return this.#send(client, { t: 'rooms', rooms: this.listPublic(typeof message.v === 'string' ? message.v : '') })
      case 'signal': return this.#signal(client, message)
      case 'relay': return this.#relay(client, message)
      case 'update': return this.#update(client, message)
      case 'kick': return this.#kick(client, message)
      case 'drop': return this.#drop(client, message)
      default: return this.#error(client, 'bad')
    }
  }

  #host (client, message) {
    if (client.room !== null || typeof message.v !== 'string' || message.v.length > 32) {
      return this.#error(client, 'bad')
    }
    if (this.rooms.size >= this.limits.maxRooms) return this.#error(client, 'busy')
    const wanted = normalizeCode(message.code)
    const code = wanted !== '' && !this.rooms.has(wanted) ? wanted : makeCode(this.randomInt, new Set(this.rooms.keys()))
    const room = {
      code,
      id: this.#makeId(),
      name: this.#cleanName(message.name),
      public: message.public === true,
      version: message.v,
      host: client,
      clients: new Map(),
      relayed: new Set(),
      banned: new Set(),
      open: true,
      window: { start: this.now(), bytes: 0 },
    }
    this.rooms.set(code, room)
    this.roomsById.set(room.id, room)
    client.room = room
    client.peer = HOST_PEER
    this.#send(client, { t: 'room', code, id: room.id })
  }

  #join (client, message) {
    if (client.room !== null) return this.#error(client, 'bad')
    if (!this.#countJoin(client.conn.ip)) return this.#error(client, 'rate')
    const room = typeof message.id === 'string' ? this.roomsById.get(message.id) : this.rooms.get(normalizeCode(message.code))
    if (room === undefined) return this.#error(client, 'no_room')
    if (room.version !== message.v) return this.#error(client, 'version')
    if (room.banned.has(client.conn.ip)) return this.#error(client, 'kicked')
    if (this.#players(room) >= this.limits.maxPlayers) return this.#error(client, 'full')
    let peer = 0
    while (peer === 0 || room.clients.has(peer)) peer = this.randomInt(2, MAX_PEER)
    client.room = room
    client.peer = peer
    room.clients.set(peer, client)
    this.#send(client, { t: 'joined', peer })
    this.#send(room.host, { t: 'peer', peer })
  }

  #signal (client, message) {
    const target = this.#partner(client, message.to)
    if (target === null) return
    const forwarded = { ...message, t: 'signal', from: client.peer }
    delete forwarded.to
    this.#send(target, forwarded)
  }

  #relay (client, message) {
    const room = client.room
    if (room === null || client.peer !== HOST_PEER) return
    const target = room.clients.get(message.peer)
    if (target === undefined || room.relayed.has(target.peer)) return
    if (this.relayBytes >= this.limits.relayBudgetBytes) return this.#error(client, 'budget')
    room.relayed.add(target.peer)
    this.#send(client, { t: 'relay', peer: target.peer })
    this.#send(target, { t: 'relay', peer: HOST_PEER })
  }

  #onBinary (client, data) {
    client.lastSeen = this.now()
    const room = client.room
    if (room === null || data.length < RELAY_HEADER || data.length > this.limits.maxRelayFrame) return
    const to = client.peer === HOST_PEER ? data.readUInt32LE(0) : HOST_PEER
    const target = this.#partner(client, to)
    const relayedPeer = client.peer === HOST_PEER ? to : client.peer
    if (target === null || !room.relayed.has(relayedPeer)) return
    if (this.relayBytes >= this.limits.relayBudgetBytes) return
    const buffered = target.conn.bufferedBytes ?? 0
    if (buffered > this.limits.maxBufferedBytes) {
      this.#leave(target)
      target.conn.close(1008)
      return
    }
    if (data[5] !== RELIABLE && buffered > this.limits.slowBufferedBytes) return
    const now = this.now()
    if (now - room.window.start >= SECOND_MS) room.window = { start: now, bytes: 0 }
    if (data[5] !== RELIABLE && room.window.bytes + data.length > this.limits.relayBytesPerSecond) return
    room.window.bytes += data.length
    const frame = Buffer.from(data)
    frame.writeUInt32LE(client.peer, 0)
    this.relayBytes += frame.length
    target.conn.sendBinary(frame)
  }

  #update (client, message) {
    if (client.room !== null && client.peer === HOST_PEER) client.room.open = message.open !== false
  }

  #kick (client, message) {
    const room = client.room
    if (room === null || client.peer !== HOST_PEER) return
    const target = room.clients.get(message.peer)
    if (target === undefined) return
    room.banned.add(target.conn.ip)
    this.#error(target, 'kicked')
    // Sai da sala e do repasse agora; a conexão fecha depois, para o aviso chegar antes.
    this.#leave(target)
    this.schedule(() => target.conn.close(1000), this.limits.kickCloseMs)
  }

  // O Host desligou um jogador sem bani-lo: ele sai da sala e do repasse.
  #drop (client, message) {
    const room = client.room
    if (room === null || client.peer !== HOST_PEER) return
    const target = room.clients.get(message.peer)
    if (target === undefined) return
    room.clients.delete(target.peer)
    room.relayed.delete(target.peer)
    target.room = null
    this.#send(target, { t: 'closed' })
  }

  #leave (client) {
    const room = client.room
    if (room === null) return
    client.room = null
    if (client.peer === HOST_PEER) {
      this.rooms.delete(room.code)
      this.roomsById.delete(room.id)
      for (const other of room.clients.values()) {
        other.room = null
        this.#send(other, { t: 'closed' })
      }
      return
    }
    room.clients.delete(client.peer)
    room.relayed.delete(client.peer)
    this.#send(room.host, { t: 'gone', peer: client.peer })
  }

  // O outro lado de um par Host-cliente da mesma sala, ou null.
  #partner (client, to) {
    const room = client.room
    if (room === null) return null
    if (client.peer === HOST_PEER) return room.clients.get(to) ?? null
    return to === HOST_PEER ? room.host : null
  }

  #players (room) {
    return 1 + room.clients.size
  }

  #countJoin (ip) {
    const now = this.now()
    const recent = (this.joins.get(ip) ?? []).filter((time) => now - time < MINUTE_MS)
    recent.push(now)
    this.joins.set(ip, recent)
    if (this.joins.size > 10_000) this.#pruneJoins(now)
    return recent.length <= this.limits.joinsPerMinute
  }

  #pruneJoins (now) {
    for (const [ip, times] of this.joins) {
      if (times.every((time) => now - time >= MINUTE_MS)) this.joins.delete(ip)
    }
  }

  #cleanName (name) {
    const letters = Array.from(typeof name === 'string' ? name : '').filter((letter) => NAME_CHARACTER.test(letter))
    const cleaned = letters.join('').replace(/\s+/gu, ' ').trim()
    return Array.from(cleaned).slice(0, this.limits.nameMax).join('').trim() || DEFAULT_NAME
  }

  #makeId () {
    for (;;) {
      let id = ''
      for (let index = 0; index < ID_LENGTH; index++) id += ID_ALPHABET[this.randomInt(0, ID_ALPHABET.length)]
      if (!this.roomsById.has(id)) return id
    }
  }

  #error (client, code) {
    this.#send(client, { t: 'error', code })
  }

  #send (client, message) {
    client.conn.sendText(JSON.stringify(message))
  }
}
