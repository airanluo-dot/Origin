const root = document.documentElement
const mode = document.querySelector<HTMLButtonElement>('#mode')!
const preference = document.querySelector<HTMLSelectElement>('#theme')!
const media = matchMedia('(prefers-color-scheme:dark)')
function setTheme(value: string, store = false) {
  const theme = value === 'system' ? (media.matches ? 'dark' : 'light') : value
  root.dataset.preference = preference.value = value
  root.dataset.theme = theme
  mode.title = theme === 'dark' ? '使用浅色外观' : '使用深色外观'
  mode.setAttribute('aria-label', mode.title)
  if (store)
    try {
      localStorage.setItem('origin.theme', value)
    } catch {}
}
setTheme(root.dataset.preference || 'system')
preference.addEventListener('change', () => setTheme(preference.value, true))
mode.addEventListener('click', () => setTheme(root.dataset.theme === 'dark' ? 'light' : 'dark', true))
media.addEventListener('change', () => setTheme(preference.value))
const nav = document.getElementById('global-nav')!
const menu = document.getElementById('menu')!
function toggleMenu(on: boolean) {
  menu.setAttribute('aria-expanded', String(on))
  menu.setAttribute('aria-label', on ? '关闭导航' : '打开导航')
  nav.classList.toggle('open', on)
}
menu.addEventListener('click', () => toggleMenu(!nav.classList.contains('open')))
document.addEventListener('click', (e) => {
  if (!menu.contains(e.target as Node)) toggleMenu(false)
})
document.addEventListener('focusin', (e) => {
  if (!nav.contains(e.target as Node) && !menu.contains(e.target as Node)) toggleMenu(false)
})
const finder = document.querySelector<HTMLDialogElement>('#finder')!
function search(e: Event) {
  if (!finder.showModal) return
  e.preventDefault()
  toggleMenu(false)
  finder.showModal()
  finder.querySelector('input')?.focus()
}
document.getElementById('open-search')?.addEventListener('click', (e) => {
  if (!e.metaKey && !e.ctrlKey && !e.shiftKey) search(e)
})
finder.querySelector('[data-close]')?.addEventListener('click', () => finder.close())
finder.addEventListener('click', (e) => {
  if (e.target === finder) {
    const b = finder.getBoundingClientRect()
    if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) finder.close()
  }
})
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') search(e)
  if (e.key === 'Escape' && nav.classList.contains('open')) {
    toggleMenu(false)
    menu.focus()
  }
})
function revealHash() {
  if (location.hash.length < 2) return
  try {
    const target = document.getElementById(decodeURIComponent(location.hash.slice(1)))
    if (!target) return
    let d = target.closest('details')
    let changed = false
    while (d) {
      if (!d.open) {
        d.open = true
        changed = true
      }
      d = d.parentElement?.closest('details') ?? null
    }
    if (changed) requestAnimationFrame(() => target.scrollIntoView({ block: 'start' }))
  } catch {}
}
addEventListener('hashchange', revealHash)
revealHash()
export {}
