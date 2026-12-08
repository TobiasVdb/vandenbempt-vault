import { WebSocketServer } from 'ws'
import { createHash, randomUUID } from 'node:crypto'

export const RETURN_HOME_WS = '/return-home/live'
const validPlayer = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const validMission = value => typeof value === 'string' && value.length > 0 && value.length <= 120 && !/[\x00-\x1f]/.test(value)
const playerHash = value => createHash('sha256').update(value).digest('hex')

export async function initializeReturnHomeDatabase(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS return_home_scores (
    mission TEXT NOT NULL, player_hash TEXT NOT NULL, score INTEGER NOT NULL CHECK (score BETWEEN 1 AND 10000),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (mission, player_hash))`)
}

export function createReturnHomeService({ app, pool, isDbReady }) {
  const rooms = new Map()
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 })
  const stateFor = (mission, player) => pool.query(`SELECT
    (SELECT COUNT(*) + 1 FROM return_home_scores WHERE mission=$1 AND score > own.score)::int AS rank,
    (SELECT MAX(score)::int FROM return_home_scores WHERE mission=$1) AS top_score,
    (SELECT COUNT(*)::int FROM return_home_scores WHERE mission=$1) AS players
    FROM (SELECT score FROM return_home_scores WHERE mission=$1 AND player_hash=$2) own`, [mission, playerHash(player)])
  const summary = async (mission, player) => {
    const result = await stateFor(mission, player)
    if (result.rows.length) return result.rows[0]
    const totals = await pool.query('SELECT MAX(score)::int AS top_score, COUNT(*)::int AS players FROM return_home_scores WHERE mission=$1', [mission])
    return { rank: null, ...totals.rows[0] }
  }
  app.get('/return-home/v1/leaderboard', async (req, res) => {
    const mission = req.query.mission, player = req.get('X-Player-ID')
    if (!validMission(mission) || !validPlayer(player)) return res.status(400).json({ error: 'Invalid request' })
    if (!pool || !isDbReady()) return res.status(503).json({ error: 'Leaderboard unavailable' })
    try { return res.json(await summary(mission, player)) } catch { return res.status(503).json({ error: 'Leaderboard unavailable' }) }
  })
  app.post('/return-home/v1/score', async (req, res) => {
    const { mission, player, score } = req.body || {}
    if (!validMission(mission) || !validPlayer(player) || !Number.isInteger(score) || score < 1 || score > 10000) return res.status(400).json({ error: 'Invalid score' })
    if (!pool || !isDbReady()) return res.status(503).json({ error: 'Leaderboard unavailable' })
    try {
      await pool.query(`INSERT INTO return_home_scores(mission, player_hash, score) VALUES($1,$2,$3)
        ON CONFLICT(mission, player_hash) DO UPDATE SET score=GREATEST(return_home_scores.score, EXCLUDED.score), updated_at=NOW()`, [mission, playerHash(player), score])
      return res.json(await summary(mission, player))
    } catch { return res.status(503).json({ error: 'Leaderboard unavailable' }) }
  })
  app.get('/return-home/v1/presence', (_req, res) => {
    const counts = Object.fromEntries([...rooms].map(([level, players]) => [level, players.size]))
    res.set('Cache-Control', 'no-store').json({ levels: counts })
  })
  const broadcast = (room, message, except = null) => {
    const data = JSON.stringify(message)
    for (const peer of room.values()) if (peer !== except && peer.readyState === 1 && peer.bufferedAmount < 131072) peer.send(data)
  }
  const heartbeat = setInterval(() => {
    for (const peer of wss.clients) {
      if (peer.alive === false) { peer.terminate(); continue }
      peer.alive = false
      peer.ping()
    }
  }, 30000)
  heartbeat.unref()
  wss.on('close', () => clearInterval(heartbeat))
  wss.on('connection', socket => {
    socket.alive = true
    socket.on('pong', () => { socket.alive = true })
    const id = randomUUID()
    let level = null
    let last = 0
    socket.on('message', raw => {
      let message
      try { message = JSON.parse(raw.toString()) } catch { return }
      if (message?.type === 'join' && level === null && Number.isInteger(message.level) && message.level >= 0 && message.level <= 127) {
        level = String(message.level)
        if (!rooms.has(level)) rooms.set(level, new Map())
        const room = rooms.get(level)
        if (room.size >= 64) { socket.close(1008, 'Level full'); return }
        room.set(id, socket)
        broadcast(room, { type: 'presence', count: room.size })
        return
      }
      if (message?.type !== 'pose' || level === null || Date.now() - last < 40) return
      const { aircraft, p, q, v, gear } = message
      const vector = (v, n, limit) => Array.isArray(v) && v.length === n && v.every(x => Number.isFinite(x) && Math.abs(x) <= limit)
      if (!['P-51','Baron','DC-3','L-1049','A400M','SR-71','XB-70','B-17','F-35A','DC-7C','VC-25B','Space Shuttle'].includes(aircraft) || !vector(p,3,20000000) || !vector(q,4,1.1) || !vector(v,3,3000) || !Number.isFinite(gear) || gear < 0 || gear > 1) return
      const qlen = Math.hypot(...q)
      if (qlen < .9 || qlen > 1.1) return
      last = Date.now()
      broadcast(rooms.get(level), { type: 'pose', id, aircraft, p, q: q.map(x => x / qlen), v, gear }, socket)
    })
    socket.on('close', () => {
      if (level === null) return
      const room = rooms.get(level)
      if (!room) return
      room.delete(id)
      broadcast(room, { type: 'leave', id })
      broadcast(room, { type: 'presence', count: room.size })
      if (!room.size) rooms.delete(level)
    })
    socket.on('error', () => {})
  })
  return { rooms, handleUpgrade: (req, socket, head) => wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req)) }
}
