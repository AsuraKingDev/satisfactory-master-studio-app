// Teste em Windows de verdade. Uso:
//   node windows.mjs abrir <instalador> <versão>                    instala, abre, grava um projeto e desinstala
//   node windows.mjs trocar <instalador antigo> <versão> <nova> <instalador novo>   troca a versão com o aplicativo aberto, sem baixar
//   node windows.mjs atualizar <instalador antigo> <versão> <nova>  o mesmo e atualiza pelo botão do aplicativo
import { chromium } from 'playwright-core'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const [, , mode, setup, old, next, nextSetup] = process.argv
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (what, seconds, fn) => {
  let last
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(1000)) { try { const v = await fn(); if (v) return v } catch (e) { last = e } }
  throw new Error(`Não aconteceu em ${seconds} s: ${what}. ${last ?? ''}`)
}
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' })
const version = () => run('reg', 'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Satisfactory Master Studio', '/v', 'DisplayVersion').match(/REG_SZ\s+(\S+)/)[1]
const pids = () => [...run('tasklist', '/FI', 'IMAGENAME eq satisfactory-master-studio.exe', '/FO', 'CSV', '/NH').matchAll(/"satisfactory[^"]*","(\d+)"/g)].map((m) => m[1])
const folder = join(process.env.LOCALAPPDATA, 'Satisfactory Master Studio'), exe = join(folder, 'satisfactory-master-studio.exe')
const data = [process.env.APPDATA, process.env.LOCALAPPDATA].map((d) => join(d, 'studio.satisfactorymaster.app'))
const projects = () => { const db = new DatabaseSync(join(data[0], 'studio.db'), { readOnly: true }); const n = db.prepare('SELECT count(*) n FROM projects').get().n; db.close(); return n }
const close = () => { try { run('taskkill', '/F', '/T', '/IM', 'satisfactory-master-studio.exe') } catch { /* já fechado */ } }
const clean = async () => {
  close()
  await wait(3000)
  execFileSync(join(folder, 'uninstall.exe'), ['/S'])
  await until('desinstalar', 60, () => !existsSync(exe))
  for (const d of data) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 1000 })
}

mkdirSync('telas', { recursive: true })
// Logo após publicar, o GitHub ainda pode responder com a versão anterior. O aplicativo aberto nessa hora oferece a anterior e não procura de novo.
if (mode === 'atualizar') await until(`o GitHub mostrar a versão ${next}`, 300, async () => {
  const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/releases/latest`)
  if ((await r.json()).tag_name === `v${next}`) return true
  await wait(14_000)
})
execFileSync(resolve(setup), ['/S'])
await until('instalar', 90, () => existsSync(exe) && version() === old)
console.log('Instalada:', old)
// A máquina do GitHub roda como administrador, e aí o WebView2 só aceita a porta de depuração por política da máquina.
run('reg', 'add', 'HKLM\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments', '/v', 'satisfactory-master-studio.exe', '/t', 'REG_SZ', '/d', '--remote-debugging-port=9222', '/f')
spawn(exe, { detached: true, stdio: 'ignore' }).unref()
const browser = await until('abrir o aplicativo', 90, () => chromium.connectOverCDP('http://127.0.0.1:9222'))
const page = await until('mostrar a janela', 30, () => browser.contexts()[0].pages()[0])
page.setDefaultTimeout(90_000)
const swapped = async (before) => {
  await until('trocar de versão', 180, () => version() === next)
  await until('reabrir sozinho', 60, () => pids().some((p) => !before.includes(p)))
  await wait(6000)
  if (!pids().length) throw new Error('O aplicativo reaberto fechou sozinho.')
  if (projects() !== 1) throw new Error('O projeto não sobreviveu à troca de versão.')
  console.log(`De ${old} para ${version()} (${mode}): reaberto e com o projeto preservado.`)
}
const go = (hash) => page.evaluate((h) => { location.hash = h }, hash)
try {
  await page.getByTestId('intro').waitFor()
  await page.keyboard.press('Escape')
  await page.getByTestId('intro').waitFor({ state: 'detached' })
  await go('#/construtor')
  await page.getByRole('button', { name: 'Projeto vazio' }).click()
  await until('gravar o projeto', 30, () => projects() === 1)
  if (mode === 'abrir') {
    await go('#/gerador')
    await page.locator('.names > div').first().waitFor({ state: 'attached' })
    await wait(4000)
    await page.screenshot({ path: 'telas/gerador.png' })
    await clean()
    console.log('Abriu, gravou e desinstalou.')
    process.exit(0)
  }
  if (mode === 'trocar') {
    const before = pids()
    spawn(resolve(nextSetup), ['/P', '/UPDATE', '/R'], { detached: true, stdio: 'ignore' }).unref()
    await swapped(before)
    await clean()
    process.exit(0)
  }
  // A API do GitHub pode levar alguns segundos para mostrar a versão recém-publicada.
  const notice = page.getByRole('complementary', { name: 'Atualização disponível' })
  let said
  await until(`oferecer a versão ${next}`, 180, async () => {
    if (await notice.count()) {
      const text = await notice.innerText()
      if (text.includes(next)) return true
      // O GitHub ainda respondeu com a anterior. As versões até a 0.3.1 só procuram de novo ao abrir.
      console.log('O aplicativo ofereceu:', text.split('\n')[0])
      await wait(15_000)
      await page.reload()
      await wait(3000)
      return false
    }
    // Criar o projeto termina abrindo o construtor, às vezes depois de já gravado: por isso a tela é pedida a cada tentativa.
    await go('#/configuracoes')
    await wait(500)
    const search = page.getByRole('button', { name: 'Procurar atualização' })
    if (await search.count()) {
      await search.click({ timeout: 5000 })
      for (let i = 0; i < 18; i++) { await wait(500); for (const m of await page.locator('.toast').allInnerTexts()) if (m !== said) console.log('O aplicativo disse:', said = m) }
    }
    return false
  })
  await page.screenshot({ path: 'telas/aviso.png' })
  const before = pids()
  await notice.getByRole('button', { name: 'Atualizar' }).click()
  await swapped(before)
  process.exit(0)
} catch (e) {
  await page.screenshot({ path: 'telas/falha.png', timeout: 10_000 }).catch(() => {})
  console.error(e)
  process.exit(1)
}
