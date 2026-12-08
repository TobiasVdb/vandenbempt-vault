// Local test-only WebSocket host; never used by the production server.
import express from 'express'
import http from 'node:http'
import { createReturnHomeService, RETURN_HOME_WS } from './return-home.mjs'

const app = express()
app.use(express.json())
const service = createReturnHomeService({ app, pool: null, isDbReady: () => false })
const server = http.createServer(app)
server.on('upgrade', (req, socket, head) => {
  if (req.url === RETURN_HOME_WS) service.handleUpgrade(req, socket, head)
  else socket.destroy()
})
server.listen(29579, '127.0.0.1')
