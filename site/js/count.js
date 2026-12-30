// Counts this visit with bloodhog itself. The page works the same without it.
const at = 'https://app.bloodhog.com/t.js?k=bhp_mZuHhL63369nxE5uWnhtqnugIC8r9SnyMKUSPNzfn9k'
try {
  await fetch(at, { referrerPolicy: 'no-referrer' })
  await import(at)
} catch {}
