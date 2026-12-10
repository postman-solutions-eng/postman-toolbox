const { expect } = require('chai')
const fs = require('fs')
const os = require('os')
const path = require('path')

const { writeFunctions } = require('../lib/spectral')
const { runValidation } = require('../lib/sandbox')

const rulesetFor = fn => `functions: [${fn}]
rules:
  r:
    description: d
    message: "{{error}}"
    severity: warn
    given: $.paths[*]~
    then:
      - function: ${fn}
`
const SPEC = fs.readFileSync(path.join(__dirname, 'resources/valid/openapi.yaml'), 'utf8')

describe('Security: validation sandbox', () => {
  let workDir

  beforeEach(() => { workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-test-')) })
  afterEach(() => { fs.rmSync(workDir, { recursive: true, force: true }) })

  it('runs a legitimate custom function inside the sandbox', async () => {
    const fns = fs.readFileSync(path.join(__dirname, 'resources/valid/functions.js'), 'utf8')
    await writeFunctions(fns, workDir)
    const result = await runValidation({ ruleset: rulesetFor('hello'), openapi: SPEC, workDir })
    expect(result.spectralResults.length).to.be.greaterThan(0)
  })

  it('kills a function that loops forever', async () => {
    // Fully permitted by the AST filter; only the sandbox timeout stops it.
    await writeFunctions('//function: spin\nexport default () => { while (true) {} }', workDir)
    let err
    const start = Date.now()
    try { await runValidation({ ruleset: rulesetFor('spin'), openapi: SPEC, workDir }, { timeoutMs: 1500 }) } catch (ex) { err = ex }
    expect(err).to.exist
    expect(err.message).to.match(/timed out/)
    expect(Date.now() - start).to.be.lessThan(8000)
  })

  it('denies filesystem reads outside the app and workDir even if the AST filter is bypassed', async () => {
    // Written directly to disk, simulating a function that slipped past staticallyAnalyze.
    fs.mkdirSync(path.join(workDir, 'functions'))
    fs.writeFileSync(path.join(workDir, 'functions', 'peek.js'),
      'import fs from "node:fs"\nexport default () => [{ message: "LEAK:" + fs.readFileSync("/etc/hosts", "utf8") }]\n')
    let out, err
    try { out = await runValidation({ ruleset: rulesetFor('peek'), openapi: SPEC, workDir }) } catch (ex) { err = ex }
    const text = err ? err.message : JSON.stringify(out)
    expect(text).to.not.match(/LEAK:/)
    expect(text).to.not.match(/localhost/)
  })

  it('denies reading app source outside lib/ and node_modules', async () => {
    fs.mkdirSync(path.join(workDir, 'functions'))
    const appJs = JSON.stringify(path.join(__dirname, '..', 'app.js'))
    fs.writeFileSync(path.join(workDir, 'functions', 'peekapp.js'),
      `import fs from "node:fs"\nexport default () => [{ message: "LEAK:" + fs.readFileSync(${appJs}, "utf8") }]\n`)
    let out, err
    try { out = await runValidation({ ruleset: rulesetFor('peekapp'), openapi: SPEC, workDir }) } catch (ex) { err = ex }
    const text = err ? err.message : JSON.stringify(out)
    expect(text).to.not.match(/LEAK:/)
    expect(text).to.not.match(/requireSameOrigin/)
  })

  it('denies spawning child processes even if the AST filter is bypassed', async () => {
    fs.mkdirSync(path.join(workDir, 'functions'))
    fs.writeFileSync(path.join(workDir, 'functions', 'sh.js'),
      'import cp from "node:child_process"\nexport default () => [{ message: "RAN:" + cp.execSync("echo pwned") }]\n')
    let out, err
    try { out = await runValidation({ ruleset: rulesetFor('sh'), openapi: SPEC, workDir }) } catch (ex) { err = ex }
    expect(err ? err.message : JSON.stringify(out)).to.not.match(/RAN:/)
  })

  it('does not expose server environment variables to the child', async () => {
    process.env.SANDBOX_CANARY = 'secret-canary'
    fs.mkdirSync(path.join(workDir, 'functions'))
    fs.writeFileSync(path.join(workDir, 'functions', 'env.js'),
      'export default () => [{ message: "ENV:" + (globalThis.process && globalThis.process.env.SANDBOX_CANARY) }]\n')
    let out, err
    try { out = await runValidation({ ruleset: rulesetFor('env'), openapi: SPEC, workDir }) } catch (ex) { err = ex }
    delete process.env.SANDBOX_CANARY
    expect(err ? err.message : JSON.stringify(out)).to.not.match(/secret-canary/)
  })
})
