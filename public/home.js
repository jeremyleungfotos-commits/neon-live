const last = localStorage.getItem('neon-mode')
const labels = { '/controller': 'Controller', '/host': 'Host Management', '/display': 'Display' }
if (Object.hasOwn(labels, last)) {
  const link = document.querySelector('#resume')
  link.href = last
  link.textContent = 'Continue to ' + labels[last]
  link.hidden = false
}
document.querySelectorAll('.modes a').forEach(link => link.addEventListener('click', () => localStorage.setItem('neon-mode', link.pathname)))
