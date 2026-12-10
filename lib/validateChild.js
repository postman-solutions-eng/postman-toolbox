// Runs inside the sandboxed child process spawned by lib/sandbox.js.
// Reads a JSON job from stdin, writes a single JSON line to stdout.
const { validate } = require('./spectral')

let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => { input += chunk })
process.stdin.on('end', async () => {
  let out
  try {
    const job = JSON.parse(input)
    const result = await validate(job.ruleset, job.openapi, job.workDir)
    out = { ok: true, result }
  } catch (err) {
    out = { ok: false, message: err && err.message ? err.message : String(err) }
  }
  process.stdout.write(JSON.stringify(out), () => process.exit(0))
})
