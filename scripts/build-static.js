// Vercel build: the files a browser may fetch (web/ and shared/) are copied to dist/. Only dist/ is
// published, so the server's code and the library are never served as files.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..'), out = path.join(root, 'dist');
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'web'), out, { recursive: true });
fs.cpSync(path.join(root, 'shared'), path.join(out, 'shared'), { recursive: true });
console.log('Static files copied to dist/');
