;(() => {
  const root = document.documentElement
  let preference
  try {
    preference = localStorage.getItem('origin.theme')
  } catch {}
  root.dataset.preference = ['light', 'dark'].includes(preference) ? preference : 'system'
  root.dataset.theme =
    root.dataset.preference === 'system'
      ? matchMedia('(prefers-color-scheme:dark)').matches
        ? 'dark'
        : 'light'
      : preference
  root.classList.add('js')
  document.addEventListener(
    'error',
    (e) => {
      if (!(e.target instanceof HTMLImageElement)) return
      const img = e.target
      img.hidden = true
      const next = img.nextElementSibling
      if (next?.hasAttribute('data-fallback')) next.hidden = false
      else if (img.alt && img.closest('.prose,.shot')) {
        const caption = document.createElement('span')
        caption.className = 'sub'
        caption.textContent = img.alt + ' · 图片暂不可用'
        img.after(caption)
      }
    },
    true,
  )
})()
