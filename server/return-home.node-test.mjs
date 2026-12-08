import { test } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import http from 'node:http'
import { WebSocket } from 'ws'
import { createReturnHomeService, RETURN_HOME_WS } from './return-home.mjs'

test('presence isolates levels and distributes only valid ghost poses', async t => {
  const app = express(); app.use(express.json()); const service = createReturnHomeService({ app, pool: null, isDbReady: () => false })
  const server = http.createServer(app)
  server.on('upgrade', (req,socket,head) => { if (req.url === RETURN_HOME_WS) service.handleUpgrade(req,socket,head); else socket.destroy() })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const url=`ws://127.0.0.1:${server.address().port}${RETURN_HOME_WS}`
  const open = async level => { const ws = new WebSocket(url); await new Promise(resolve=>ws.once('open',resolve)); ws.send(JSON.stringify({type:'join',level})); return ws }
  const a=await open(0), b=await open(0), c=await open(21), d=await open(29), e=await open(29), f=await open(30), g=await open(30), h=await open(31), i=await open(31)
  const received=[]; b.on('message', data=>received.push(JSON.parse(data)))
  const newMission=[]; e.on('message', data=>newMission.push(JSON.parse(data)))
  const sevenSeas=[]; g.on('message', data=>sevenSeas.push(JSON.parse(data)))
  const guardian=[]; i.on('message', data=>guardian.push(JSON.parse(data)))
  await new Promise(resolve=>setTimeout(resolve,80))
  a.send(JSON.stringify({type:'pose',aircraft:'P-51',p:[1,2,3],q:[0,0,0,1],v:[0,0,-10],gear:0}))
  d.send(JSON.stringify({type:'pose',aircraft:'F-35A',p:[0,2800,135000],q:[0,0,0,1],v:[0,0,-150],gear:0}))
  f.send(JSON.stringify({type:'pose',aircraft:'DC-7C',p:[0,1000,25000],q:[0,0,0,1],v:[0,0,-100],gear:0}))
  h.send(JSON.stringify({type:'pose',aircraft:'VC-25B',p:[0,3000,65000],q:[0,0,0,1],v:[0,0,-150],gear:0}))
  await new Promise(resolve=>setTimeout(resolve,100))
  assert.equal(received.filter(x=>x.type==='pose').length,1)
  assert.equal(newMission.filter(x=>x.type==='pose' && x.aircraft==='F-35A').length,1)
  assert.equal(sevenSeas.filter(x=>x.type==='pose' && x.aircraft==='DC-7C').length,1)
  assert.equal(guardian.filter(x=>x.type==='pose' && x.aircraft==='VC-25B').length,1)
  assert.equal(guardian.filter(x=>x.type==='pose' && x.aircraft==='DC-7C').length,0)
  const presence=await (await fetch(`http://127.0.0.1:${server.address().port}/return-home/v1/presence`)).json()
  assert.deepEqual(presence.levels, {'0':2,'21':1,'29':2,'30':2,'31':2})
  const unavailable=await fetch(`http://127.0.0.1:${server.address().port}/return-home/v1/leaderboard?mission=x`,{headers:{'X-Player-ID':'a'.repeat(64)}})
  assert.equal(unavailable.status,503)
  for(const ws of [a,b,c,d,e,f,g,h,i]) ws.terminate()
})
