// node-pty's npm package loses the "may run" mark on its Mac helper, and terminals fail without it.
const fs = require('node:fs')
const path = require('node:path')
for (const arch of ['arm64', 'x64']) {
  const f = path.join(__dirname, '..', 'node_modules', 'node-pty', 'prebuilds', `darwin-${arch}`, 'spawn-helper')
  if (fs.existsSync(f)) fs.chmodSync(f, 0o755)
}
