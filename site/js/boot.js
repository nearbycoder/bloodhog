// Decides before the first picture whether the page moves. Without this file, WebGL or the wish for motion,
// the page is complete as it is.
{
  const calm = matchMedia('(prefers-reduced-motion: reduce)')
  const gl = () => { try { return !!document.createElement('canvas').getContext('webgl2') } catch { return false } }
  if (!calm.matches && gl()) {
    document.documentElement.classList.add('live')
    if (innerHeight >= 640) document.documentElement.classList.add('pin')
  }
  calm.addEventListener('change', () => location.reload())
}
