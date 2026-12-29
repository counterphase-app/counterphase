const film = document.querySelector('video')
const play = document.querySelector('.play')
play.hidden = false
film.controls = false
play.addEventListener('click', () => {
  play.hidden = true
  film.controls = true
  film.focus()
  film.play().catch(() => { play.hidden = false })
})
film.addEventListener('ended', () => {
  film.controls = false
  film.load()
  play.hidden = false
})

function showLinkedSection() {
  const section = document.getElementById(location.hash.slice(1))
  if (section?.tagName === 'DETAILS') section.open = true
}
window.addEventListener('hashchange', showLinkedSection)
showLinkedSection()

const dialog = document.querySelector('dialog')
const promptField = dialog.querySelector('textarea')
const copy = dialog.querySelector('.copy')
const instructions = dialog.querySelector('.instructions')
const choices = { 'Claude Code': 'claude', Codex: 'codex', Antigravity: 'antigravity', Terminal: 'standalone' }
const modes = dialog.querySelectorAll('[data-mode]')
const guide = dialog.querySelector('.guide')
let selectedHost
function showMode(mode) {
  const direct = selectedHost === 'Terminal'
  const agent = mode === 'agent'
  const name = direct ? 'your local agent' : selectedHost
  const command = 'cp_setup=$(curl -fsSL https://counterphase.app/install.sh) && sh -c "$cp_setup" -- ' + choices[selectedHost]
  for (const button of modes) button.setAttribute('aria-pressed', String(button.dataset.mode === mode))
  instructions.textContent = agent
    ? 'Paste this into ' + name + '. Your agent will ask you to confirm the installation. Counterphase runs in the background on this computer and opens in your browser.'
    : 'Paste into Bash or Zsh on Mac, Linux or Ubuntu in WSL. Confirm the download to run Counterphase locally and open it in your browser.'
  if (location.protocol === 'file:') instructions.textContent = 'Local preview. Commands will work after the website and release go live. ' + instructions.textContent
  const permission = selectedHost === 'Codex' ? ' Request permission for network access and installation outside the workspace first.' : ''
  const nextStep = direct ? 'follow the printed steps' : 'follow the setup guide at the path it prints'
  promptField.value = agent
    ? 'Set up Counterphase' + (direct ? ' in standalone mode' : ' for ' + name) + '.' + permission + ' Run this locally:\n' + command + ' agent\nIf it succeeds, ' + nextStep + ' to install Counterphase on this computer and open it in my browser. Ask me before connecting any personal accounts or reading my data.'
    : command
  promptField.rows = agent ? (permission ? 10 : 8) : 3
  promptField.setAttribute('aria-label', agent ? 'Agent prompt' : 'Terminal command')
  copy.textContent = agent ? 'Copy prompt' : 'Copy command'
  dialog.querySelector('.next').textContent = direct
    ? 'Choose a local model, a provider or Continue without AI in your browser. OpenCode users can connect tools afterwards.'
    : 'Finish in your browser. If tools don’t appear, start a new session and say “Set up Counterphase”.'
}
for (const button of modes) button.onclick = () => showMode(button.dataset.mode)
for (const link of document.querySelectorAll('[data-host]')) {
  link.addEventListener('click', event => {
    if (!dialog.showModal || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    selectedHost = link.dataset.host
    const direct = selectedHost === 'Terminal'
    dialog.querySelector('h2').textContent = direct ? 'Other agents & local models' : 'Get for ' + selectedHost
    guide.href = direct ? '#other' : '#install'
    guide.textContent = direct ? 'OpenCode & model setup' : 'Manual installation'
    showMode(direct ? 'terminal' : 'agent')
    dialog.showModal()
  })
}
guide.onclick = () => {
  dialog.close()
  document.querySelector(guide.hash).open = true
}
dialog.querySelector('.close').onclick = () => dialog.close()
copy.onclick = async () => {
  try {
    const value = promptField.value
    await navigator.clipboard.writeText(value)
    if (value !== promptField.value) return
    copy.textContent = 'Copied'
  } catch {
    promptField.focus()
    promptField.select()
    if (document.execCommand?.('copy')) { copy.textContent = 'Copied'; return }
    copy.textContent = 'Select and copy the text above'
  }
}

// Draw two banks of fine lines that echo the mark. CSS handles the slow drift.
const signal = document.querySelector('.signal')
for (const side of ['left', 'right']) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 500 440')
  svg.setAttribute('preserveAspectRatio', 'none')
  svg.classList.add(side)
  for (let i = 0; i < 40; i++) {
    const path = document.createElementNS(svg.namespaceURI, 'path')
    const offset = i - 20
    path.setAttribute('d', `M-10 ${210 + offset * 6} C100 ${-40 + offset * 2} 130 ${410 - offset * 7} 255 ${270 - offset * 2} S390 ${145 + offset * 8} 510 220`)
    svg.append(path)
  }
  signal.append(svg)
}
