const { spawnSync } = require('node:child_process')
const { dirname, join } = require('node:path')

const environment = { ...process.env }
delete environment.ELECTRON_RUN_AS_NODE

// Execute the installed CLI with Node instead of spawning the npm shim. On
// Windows, spawnSync cannot launch npx.cmd directly and returns EINVAL.
const electronViteDirectory = dirname(require.resolve('electron-vite/package.json'))
const electronViteCli = join(electronViteDirectory, 'bin', 'electron-vite.js')
const result = spawnSync(process.execPath, [electronViteCli, 'dev'], {
  env: environment,
  stdio: 'inherit'
})

if (result.error) {
  console.error(`Failed to start electron-vite: ${result.error.message}`)
}

process.exit(result.status ?? 1)
