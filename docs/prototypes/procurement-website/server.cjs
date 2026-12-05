// Throwaway, localhost-only prototype server. Run: node docs\prototypes\procurement-website\server.cjs
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

if (process.env.NODE_ENV === 'production') {
  throw new Error('The procurement UI prototype must not run in production.');
}

const port = 4173;
http.createServer((request, response) => {
  if (new URL(request.url, `http://localhost:${port}`).pathname !== '/') {
    response.writeHead(404);
    response.end('Not found');
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(fs.readFileSync(path.join(__dirname, 'index.html')));
}).listen(port, '127.0.0.1', () => {
  console.log(`Prototype: http://127.0.0.1:${port}/`);
});
