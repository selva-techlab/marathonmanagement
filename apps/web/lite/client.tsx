/** @jsxImportSource preact */
import { hydrate } from 'preact'
import { Register } from './register'

const root = document.getElementById('app')!
const { config, api } = JSON.parse(document.getElementById('boot')!.textContent!)
hydrate(<Register initialConfig={config} api={api} />, root)
