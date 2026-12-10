const { spawn } = require('child_process')
const path = require('path')

const CHILD_SCRIPT = path.join(__dirname, 'validateChild.js')
const APP_ROOT = path.resolve(__dirname, '..')
const LIB_DIR = __dirname
const NODE_MODULES = path.join(APP_ROOT, 'node_modules')
const PACKAGE_JSON = path.join(APP_ROOT, 'package.json')

const DEFAULT_TIMEOUT_MS = parseInt(process.env.VALIDATION_TIMEOUT_MS, 10) || 10 * 1000
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024
const MAX_HEAP_MB = 256

/**
 * Runs validate() in a separate Node process locked down with the Node
 * permission model: no child processes, workers, addons or WASI, filesystem
 * reads limited to lib/, node_modules and package.json (not app.js, views or other repo files) and the per-request workDir,
 * writes limited to workDir. The child gets an empty environment (no secrets),
 * a heap cap, and is killed if it exceeds the timeout, so a user function that
 * loops forever or escapes the AST filter cannot hang or take over the server.
 *
 * Note: Node's permission model does not restrict network access.
 */
function runValidation ({ ruleset, openapi, workDir }, options = {}) {
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      '--permission',
      `--allow-fs-read=${LIB_DIR}`,
      `--allow-fs-read=${NODE_MODULES}`,
      `--allow-fs-read=${PACKAGE_JSON}`,
      `--allow-fs-read=${workDir}`,
      `--allow-fs-write=${workDir}`,
      `--max-old-space-size=${MAX_HEAP_MB}`,
      CHILD_SCRIPT
    ], { env: {}, stdio: ['pipe', 'pipe', 'pipe'] })

    let stdout = ''
    let stdoutBytes = 0
    let settled = false
    let killedFor = null

    const finish = fn => value => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }
    const done = finish(resolve)
    const fail = finish(reject)

    const timer = setTimeout(() => {
      killedFor = `Validation timed out after ${timeoutMs / 1000}s.`
      child.kill('SIGKILL')
    }, timeoutMs)

    child.stdout.on('data', chunk => {
      stdoutBytes += chunk.length
      if (stdoutBytes > MAX_OUTPUT_BYTES) {
        killedFor = 'Validation output too large.'
        child.kill('SIGKILL')
        return
      }
      stdout += chunk
    })
    child.stderr.on('data', d => { if (process.env.SANDBOX_DEBUG) process.stderr.write(d) })
    child.stdin.on('error', () => {}) // child may exit before reading input

    child.on('error', err => fail(err))
    child.on('close', () => {
      if (killedFor) return fail(new Error(killedFor))
      try {
        const out = JSON.parse(stdout)
        if (out.ok) return done(out.result)
        return fail(new Error(out.message))
      } catch (ex) {
        return fail(new Error('Validation failed unexpectedly.'))
      }
    })

    child.stdin.end(JSON.stringify({ ruleset: String(ruleset || ''), openapi: String(openapi || ''), workDir }))
  })
}

module.exports = { runValidation }
