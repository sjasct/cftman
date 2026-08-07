const { spawnSync } = require('node:child_process')

const environment = { ...process.env }
delete environment.ELECTRON_RUN_AS_NODE

const command = process.platform === 'win32' ? 'npx.cmd' : 'npx'
const result = spawnSync(command, ['electron-vite', 'dev'], {
  env: environment,
  stdio: 'inherit'
})

process.exit(result.status ?? 1)
