const form = document.querySelector<HTMLFormElement>('[data-filters]')
if (form) {
  const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-row]'))
  const controls = Array.from(form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input,select'))
  const fold = (s: string) => s.normalize('NFKC').toLowerCase()
  function apply(update = true) {
    const params = new URLSearchParams()
    for (const c of controls) if (c.value.trim()) params.set(c.name, c.value.trim())
    let count = 0
    for (const row of rows) {
      const matches = [...params].every(([field, value]) => {
        if (field === 'q') return fold(row.dataset.text || row.textContent || '').includes(fold(value))
        const attr = row.dataset[field] ?? ''
        return attr.startsWith('[') ? (JSON.parse(attr) as string[]).includes(value) : attr === value
      })
      row.hidden = !matches
      if (matches) count++
      for (const asset of row.querySelectorAll<HTMLElement>('[data-file-arch]')) {
        asset.hidden = !!(
          params.get('arch') &&
          asset.dataset.fileArch &&
          asset.dataset.fileArch !== params.get('arch')
        )
      }
    }
    for (const section of document.querySelectorAll<HTMLElement>('[data-results-group]')) {
      section.hidden = !section.querySelector('[data-row]:not([hidden])')
    }
    const feedback = form!.querySelector<HTMLElement>('[data-results]')!
    feedback.textContent = params.size ? count + ' ' + form!.dataset.noun : ''
    document.querySelectorAll<HTMLElement>('[data-empty]').forEach((el) => (el.hidden = count !== 0))
    if (update) {
      const url = new URL(location.href)
      url.search = params.toString()
      url.hash = ''
      history.replaceState(null, '', url)
    }
  }
  function restore() {
    const params = new URLSearchParams(location.search)
    for (const c of controls) {
      let value = params.get(c.name) || ''
      if (c.name === 'arch' && ['x64', 'amd64'].includes(fold(value))) value = 'x86_64'
      if (c.name === 'project') {
        const aliases = JSON.parse(form!.dataset.aliases || '{}')
        if (Object.hasOwn(aliases, fold(value))) value = aliases[fold(value)]
      }
      if (c instanceof HTMLSelectElement) {
        const option = [...c.options].find((o) => fold(o.value) === fold(value))
        c.value = option?.value || ''
      } else c.value = value
    }
    apply(false)
  }
  form.addEventListener('reset', () => requestAnimationFrame(() => apply()))
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    apply()
  })
  form.addEventListener('input', () => apply())
  form.addEventListener('change', () => apply())
  addEventListener('popstate', restore)
  restore()
}
export {}
