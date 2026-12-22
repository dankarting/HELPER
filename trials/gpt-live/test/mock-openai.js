// Dry-test stand-in for POST /v1/live/sessions. A second browser page (mock-peer.html) is the "model":
// it answers the SDP offer, and the test driver makes it emit GPT-Live events and play audio.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
let pendingOffer = null, answerWaiter = null;
const received = [];
http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (req.url === '/peer') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(fs.readFileSync(path.join(__dirname, 'mock-peer.html'))); }
    if (req.url === '/v1/live/sessions' && req.method === 'POST') {
      const j = JSON.parse(body);
      received.push(j);
      if (req.headers.authorization !== 'Bearer mock-key') { res.writeHead(401); return res.end('{"error":{"message":"bad key"}}'); }
      if (process.env.MOCK_FAIL) { res.writeHead(400); return res.end('{"error":{"message":"mock failure"}}'); }
      pendingOffer = j.transport.sdp;
      answerWaiter = (sdp) => { res.writeHead(201, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ session: { id: 'sess_mock_' + Date.now() }, transport: { type: 'webrtc', sdp } })); };
      return;
    }
    if (req.url === '/offer') { res.writeHead(200, { 'Content-Type': 'application/json' }); const o = pendingOffer; pendingOffer = null; return res.end(JSON.stringify({ sdp: o })); }
    if (req.url === '/answer' && req.method === 'POST') { answerWaiter && answerWaiter(JSON.parse(body).sdp); answerWaiter = null; res.writeHead(200); return res.end('{}'); }
    if (req.url === '/received') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(received)); }
    res.writeHead(404); res.end();
  });
}).listen(8790, '127.0.0.1', () => console.log('mock openai on 8790'));
