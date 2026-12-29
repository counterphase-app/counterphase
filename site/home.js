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
const kitInstall = {
  'Claude Code': 'sh ./plugin/install.sh claude --marketplace "$PWD"',
  Codex: 'sh ./plugin/install.sh codex --marketplace "$PWD"',
  'Antigravity': 'agy plugin install ./plugin',
  Terminal: 'sh ./plugin/counterphase.sh plan && sh ./plugin/counterphase.sh install && sh ./plugin/counterphase.sh open'
}
for (const link of document.querySelectorAll('[data-host]')) {
  link.addEventListener('click', event => {
    if (!dialog.showModal || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    const host = link.dataset.host
    const direct = host === 'Terminal'
    dialog.querySelector('.experimental').hidden = host !== 'Antigravity'
    dialog.querySelector('h2').textContent = direct ? 'Other agents and local models' : host
    const guide = dialog.querySelector('.guide')
    guide.href = direct ? '#other' : '#install'
    guide.onclick = () => {
      dialog.close()
      document.querySelector(guide.hash).open = true
    }
    guide.textContent = direct ? 'Model and MCP setup ↗' : 'Setup guide ↗'
    instructions.textContent = direct
      ? 'From the unpacked beta kit folder, review the plan and confirm installation. Choose a local model, a provider or Continue without AI. For OpenCode and other MCP clients, follow the setup guide below.'
      : 'In Terminal, run this from the unpacked beta kit folder. Review any permission requests. If setup doesn’t start, open a fresh ' + host + ' session and ask it to “Set up Counterphase”.'
    promptField.value = kitInstall[host]
    promptField.rows = 3
    promptField.setAttribute('aria-label', 'Terminal command')
    copy.textContent = 'Copy command'
    dialog.showModal()
  })
}
dialog.querySelector('.close').onclick = () => dialog.close()
copy.onclick = async () => {
  try {
    await navigator.clipboard.writeText(promptField.value)
    copy.textContent = 'Copied'
  } catch {
    promptField.select()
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
