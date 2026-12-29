// Settings has its own address, and it is not mistaken for a tab.
import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const { outputFiles } = await build({ entryPoints: ['src/lib/nav.ts'], bundle: true, write: false, format: 'esm' })
const nav = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'))

test('only the settings address opens Settings', () => {
  assert.equal(nav.panelIn(nav.PANEL_HREF.settings), 'settings')
  assert.equal(nav.panelIn(nav.PANEL_HREF.upload), 'upload')
  assert.equal(nav.panelIn('#/settings?x=1'), 'settings')
  for (const h of ['', '#/', '#/report?scope=all', '#/lessons/settings', '#/settingsx', '#/uploads']) assert.equal(nav.panelIn(h), null, h)
})
