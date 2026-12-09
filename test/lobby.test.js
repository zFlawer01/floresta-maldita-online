import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Lobby, DEFAULT_LIMITS } from '../src/lobby.js'
import { CODE_ALPHABET } from '../src/codes.js'

const V = '0.9.1/3'

function fakeConn (ip = '10.0.0.1') {
  const conn = new EventEmitter()
  conn.ip = ip
  conn.texts = []
  conn.binaries = []
  conn.closed = null
  conn.sendText = (text) => conn.texts.push(JSON.parse(text))
  conn.sendBinary = (data) => conn.binaries.push(Buffer.from(data))
  conn.close = (code = 1000) => {
    if (conn.closed !== null) return
    conn.closed = code
    conn.emit('close')
  }
  conn.last = (type) => [...conn.texts].reverse().find((message) => message.t === type)
  return conn
}

function send (conn, message) {
  conn.emit('text', JSON.stringify(message))
}

function relayFrame (peer, channel, mode, size) {
  const frame = Buffer.alloc(6 + size, 7)
  frame.writeUInt32LE(peer, 0)
  frame[4] = channel
  frame[5] = mode
  return frame
}

function setup (options = {}) {
  let clock = 1_000_000
  let seed = 17
  const later = []
  const lobby = new Lobby({
    now: () => clock,
    schedule: (callback, ms) => later.push({ callback, ms }),
    randomInt: (min, max) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return min + (seed % (max - min))
    },
    limits: { ...DEFAULT_LIMITS, ...options },
  })
  const connect = (ip) => {
    const conn = fakeConn(ip)
    lobby.attach(conn)
    return conn
  }
  const host = (fields = {}, ip = '10.0.0.1') => {
    const conn = connect(ip)
    send(conn, { t: 'host', v: V, name: 'Sala do Rafa', public: false, ...fields })
    return conn
  }
  const join = (target, ip = '10.0.0.2', version = V) => {
    const conn = connect(ip)
    send(conn, { t: 'join', v: version, ...target })
    return conn
  }
  const runLater = () => later.splice(0).forEach(({ callback }) => callback())
  return { lobby, connect, host, join, runLater, tick: (ms) => { clock += ms } }
}

test('host cria sala privada com código de 6 letras do alfabeto e não lista', () => {
  const { lobby, host } = setup()
  const room = host().last('room')
  assert.equal(room.code.length, 6)
  for (const letter of room.code) assert.ok(CODE_ALPHABET.includes(letter))
  assert.ok(room.id.length >= 8)
  assert.deepEqual(lobby.listPublic(V), [])
})

test('host cria sala pública que aparece em listPublic só na mesma versão', () => {
  const { lobby, host } = setup()
  const room = host({ public: true }).last('room')
  assert.deepEqual(lobby.listPublic(V), [{ id: room.id, name: 'Sala do Rafa', players: 1, max: 4 }])
  assert.deepEqual(lobby.listPublic('0.9.0/2'), [])
})

test('list pelo WebSocket devolve as mesmas salas', () => {
  const { host, connect } = setup()
  const room = host({ public: true }).last('room')
  const viewer = connect('10.0.0.9')
  send(viewer, { t: 'list', v: V })
  assert.deepEqual(viewer.last('rooms').rooms.map((entry) => entry.id), [room.id])
})

test('join por código e por id dá peer >= 2 ao cliente e avisa o Host com peer', () => {
  const { host, join } = setup()
  const owner = host({ public: true })
  const { code, id } = owner.last('room')
  const first = join({ code: code.toLowerCase() })
  const second = join({ id }, '10.0.0.3')
  const peers = [first.last('joined').peer, second.last('joined').peer]
  for (const peer of peers) assert.ok(peer >= 2 && peer < 2 ** 31)
  assert.notEqual(peers[0], peers[1])
  assert.deepEqual(owner.texts.filter((message) => message.t === 'peer').map((message) => message.peer), peers)
})

test('quinto jogador recebe error full; sala cheia some da lista', () => {
  const { lobby, host, join } = setup()
  const { code } = host({ public: true }).last('room')
  for (let index = 0; index < 3; index++) assert.ok(join({ code }, `10.0.1.${index}`).last('joined'))
  assert.deepEqual(lobby.listPublic(V), [])
  assert.equal(join({ code }, '10.0.2.1').last('error').code, 'full')
})

test('versão diferente recebe error version', () => {
  const { host, join } = setup()
  const { code } = host().last('room')
  assert.equal(join({ code }, '10.0.0.2', '0.9.0/2').last('error').code, 'version')
})

test('código inexistente recebe error no_room', () => {
  const { join } = setup()
  assert.equal(join({ code: 'ZZZZZZ' }).last('error').code, 'no_room')
})

test('signal só passa entre Host e cliente da mesma sala', () => {
  const { host, join } = setup()
  const owner = host()
  const other = host({}, '10.9.9.9')
  const { code } = owner.last('room')
  const alice = join({ code }, '10.0.0.2')
  const bob = join({ code }, '10.0.0.3')
  const outsider = join({ code: other.last('room').code }, '10.0.0.4')
  const alicePeer = alice.last('joined').peer
  const bobPeer = bob.last('joined').peer
  send(owner, { t: 'signal', to: alicePeer, kind: 'offer', sdp: 'x' })
  assert.deepEqual(alice.last('signal'), { t: 'signal', from: 1, kind: 'offer', sdp: 'x' })
  send(alice, { t: 'signal', to: 1, kind: 'answer', sdp: 'y' })
  assert.deepEqual(owner.last('signal'), { t: 'signal', from: alicePeer, kind: 'answer', sdp: 'y' })
  send(alice, { t: 'signal', to: bobPeer, kind: 'answer', sdp: 'z' })
  assert.equal(bob.last('signal'), undefined)
  send(owner, { t: 'signal', to: outsider.last('joined').peer, kind: 'offer', sdp: 'w' })
  assert.equal(outsider.last('signal'), undefined)
})

test('relay só depois de relay {peer}; troca peer pela origem', () => {
  const { host, join } = setup()
  const owner = host()
  const client = join({ code: owner.last('room').code })
  const peer = client.last('joined').peer
  client.emit('binary', relayFrame(1, 0, 2, 10))
  assert.equal(owner.binaries.length, 0)
  send(owner, { t: 'relay', peer })
  assert.deepEqual(owner.last('relay'), { t: 'relay', peer })
  assert.deepEqual(client.last('relay'), { t: 'relay', peer: 1 })
  client.emit('binary', relayFrame(1, 0, 2, 10))
  assert.equal(owner.binaries.length, 1)
  assert.equal(owner.binaries[0].readUInt32LE(0), peer)
  owner.emit('binary', relayFrame(peer, 2, 2, 10))
  assert.equal(client.binaries.length, 1)
  assert.equal(client.binaries[0].readUInt32LE(0), 1)
  assert.equal(client.binaries[0][4], 2)
})

test('acima de 64 KB/s o repasse descarta modos 0 e 1, nunca o 2', () => {
  const { host, join, tick } = setup()
  const owner = host()
  const client = join({ code: owner.last('room').code })
  const peer = client.last('joined').peer
  send(owner, { t: 'relay', peer })
  for (let index = 0; index < 5; index++) client.emit('binary', relayFrame(1, 1, 1, 16000))
  assert.equal(owner.binaries.length, 4)
  client.emit('binary', relayFrame(1, 0, 2, 16000))
  assert.equal(owner.binaries.length, 5)
  tick(1000)
  client.emit('binary', relayFrame(1, 1, 1, 16000))
  assert.equal(owner.binaries.length, 6)
})

test('após o orçamento repassado, relay novo recebe error budget', () => {
  const { lobby, host, join } = setup({ relayBudgetBytes: 1000 })
  const owner = host()
  const { code } = owner.last('room')
  const first = join({ code }, '10.0.0.2')
  const second = join({ code }, '10.0.0.3')
  send(owner, { t: 'relay', peer: first.last('joined').peer })
  first.emit('binary', relayFrame(1, 0, 2, 2000))
  assert.ok(lobby.stats().relayBytes >= 2000)
  send(owner, { t: 'relay', peer: second.last('joined').peer })
  assert.equal(owner.last('error').code, 'budget')
  assert.equal(second.last('relay'), undefined)
})

test('nome com controle e emoji vira até 24 caracteres; vazio vira Sala', () => {
  const { lobby, host } = setup()
  host({ public: true, name: '\nA😀' + 'b'.repeat(200) }, '10.0.0.1')
  host({ public: true, name: ' \t ' }, '10.0.0.2')
  const names = lobby.listPublic(V).map((room) => room.name).sort()
  assert.deepEqual(names, ['A' + 'b'.repeat(23), 'Sala'])
})

test('21ª tentativa de join no mesmo minuto e IP recebe error rate', () => {
  const { host, join, tick } = setup()
  host()
  for (let index = 0; index < 20; index++) {
    assert.equal(join({ code: 'ZZZZZZ' }, '10.0.0.5').last('error').code, 'no_room')
  }
  assert.equal(join({ code: 'ZZZZZZ' }, '10.0.0.5').last('error').code, 'rate')
  tick(61_000)
  assert.equal(join({ code: 'ZZZZZZ' }, '10.0.0.5').last('error').code, 'no_room')
})

// O jogo lê o aviso só com a conexão aberta: fechar junto com ele faria o aviso se perder.
test('kick avisa, tira da sala na hora e só fecha depois; o mesmo IP recebe error kicked ao voltar', () => {
  const { host, join, runLater } = setup()
  const owner = host()
  const { code } = owner.last('room')
  const client = join({ code }, '10.0.0.7')
  const peer = client.last('joined').peer
  send(owner, { t: 'kick', peer })
  assert.equal(client.last('error').code, 'kicked')
  assert.equal(client.closed, null)
  assert.deepEqual(owner.last('gone'), { t: 'gone', peer })
  client.emit('binary', relayFrame(1, 0, 2, 10))
  assert.equal(owner.binaries.length, 0)
  runLater()
  assert.notEqual(client.closed, null)
  assert.equal(join({ code }, '10.0.0.7').last('error').code, 'kicked')
})

test('drop tira o cliente da sala, avisa closed e não bane', () => {
  const { lobby, host, join } = setup()
  const owner = host({ public: true })
  const { code, id } = owner.last('room')
  const client = join({ code }, '10.0.0.7')
  const peer = client.last('joined').peer
  send(owner, { t: 'relay', peer })
  send(owner, { t: 'drop', peer })
  assert.deepEqual(client.last('closed'), { t: 'closed' })
  assert.equal(client.closed, null)
  assert.equal(lobby.listPublic(V)[0].players, 1)
  client.emit('binary', relayFrame(1, 0, 2, 10))
  assert.equal(owner.binaries.length, 0)
  assert.ok(join({ id }, '10.0.0.7').last('joined'))
})

test('Host sai: clientes recebem closed e a sala some; cliente sai: Host recebe gone', () => {
  const { lobby, host, join } = setup()
  const owner = host({ public: true })
  const { code } = owner.last('room')
  const leaving = join({ code }, '10.0.0.2')
  const staying = join({ code }, '10.0.0.3')
  const peer = leaving.last('joined').peer
  leaving.close()
  assert.deepEqual(owner.last('gone'), { t: 'gone', peer })
  owner.close()
  assert.deepEqual(staying.last('closed'), { t: 'closed' })
  assert.deepEqual(lobby.listPublic(V), [])
  assert.equal(lobby.stats().rooms, 0)
})

test('host com code de sala que não existe mais recupera o mesmo código', () => {
  const { host } = setup()
  const first = host()
  const { code } = first.last('room')
  first.close()
  assert.equal(host({ code }).last('room').code, code)
  assert.notEqual(host({ code }, '10.0.0.8').last('room').code, code)
})

test('a sala além do limite recebe error busy', () => {
  const { host } = setup({ maxRooms: 2 })
  host({}, '10.0.0.1')
  host({}, '10.0.0.2')
  assert.equal(host({}, '10.0.0.3').last('error').code, 'busy')
})

test('update open false tira a sala da lista', () => {
  const { lobby, host } = setup()
  const owner = host({ public: true })
  send(owner, { t: 'update', players: 1, open: false })
  assert.deepEqual(lobby.listPublic(V), [])
})

test('mensagem inválida recebe error bad e ping recebe pong', () => {
  const { connect } = setup()
  const conn = connect()
  conn.emit('text', '{nada')
  assert.equal(conn.last('error').code, 'bad')
  send(conn, { t: 'ping' })
  assert.deepEqual(conn.last('pong'), { t: 'pong' })
})

test('v que não é texto não derruba o servidor: list responde sem salas', () => {
  const { connect } = setup()
  const conn = connect()
  assert.doesNotThrow(() => send(conn, { t: 'list', v: { toString: 1 } }))
  assert.deepEqual(conn.last('rooms'), { t: 'rooms', rooms: [] })
})

test('conexão calada por mais de 60 s é fechada; o Host recebe gone', () => {
  const { lobby, host, join, tick } = setup()
  const owner = host()
  const client = join({ code: owner.last('room').code })
  const peer = client.last('joined').peer
  tick(40_000)
  send(owner, { t: 'ping' })
  tick(21_000)
  lobby.sweep()
  assert.notEqual(client.closed, null)
  assert.equal(owner.closed, null)
  assert.deepEqual(owner.last('gone'), { t: 'gone', peer })
})

test('repasse: o orçamento total vale para cada quadro, não só ao pedir', () => {
  const { host, join } = setup({ relayBudgetBytes: 1000 })
  const owner = host()
  const client = join({ code: owner.last('room').code })
  send(owner, { t: 'relay', peer: client.last('joined').peer })
  client.emit('binary', relayFrame(1, 0, 2, 2000))
  client.emit('binary', relayFrame(1, 0, 2, 10))
  assert.equal(owner.binaries.length, 1)
})

test('repasse: destino com fila cheia perde os quadros não confiáveis e, muito cheia, é fechado', () => {
  const { host, join } = setup()
  const owner = host()
  const client = join({ code: owner.last('room').code })
  send(owner, { t: 'relay', peer: client.last('joined').peer })
  owner.bufferedBytes = 300_000
  client.emit('binary', relayFrame(1, 1, 1, 100))
  assert.equal(owner.binaries.length, 0)
  client.emit('binary', relayFrame(1, 0, 2, 100))
  assert.equal(owner.binaries.length, 1)
  owner.bufferedBytes = 5_000_000
  client.emit('binary', relayFrame(1, 0, 2, 100))
  assert.equal(owner.binaries.length, 1)
  assert.notEqual(owner.closed, null)
})
