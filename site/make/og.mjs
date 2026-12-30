// Writes og.html from index.html, so that the picture has the same small sites and the same hog.
import fs from 'node:fs'
const at = f => new URL(f, import.meta.url), page = fs.readFileSync(at('../index.html'), 'utf8')
const minis = page.match(/<button type="button" class="mini"[\s\S]*?<\/button>/g).join(''), hog = page.match(/<svg class="hog"[\s\S]*?<\/svg>/)[0].replace('class="hog"', 'class="hog og-hog"')
// x, y, radius, the direction it flies in degrees (0 is down), tail
const drops = [[742, 176, 8, -20, 2], [742, 250, 9, -50, 2.4], [770, 330, 8, -68, 2.8], [716, 372, 7, -80, 3], [796, 400, 7, -84, 3.2], [1122, 205, 9, 14, 2.2], [838, 424, 6, -86, 3.2]]
const drop = ([x, y, r, a, k]) => `<path transform="translate(${x} ${y}) rotate(${a}) scale(${r})" d="M0 ${-1.2 - k}C.12 ${-k} .3 ${-k * .75} .62 -.8A1 1 0 1 1 -.62 -.8C-.3 ${-k * .75} -.12 ${-k} 0 ${-1.2 - k}Z"/>`
const stream = '<path d="M930 545C934 575 922 600 929 640H957C953 605 962 580 956 545Z"/>'
fs.writeFileSync(at('og.html'), `<!DOCTYPE html><html lang="en" data-mode="light"><meta charset="utf-8"><title>bloodhog</title><link rel="stylesheet" href="../css/site.css"><link rel="stylesheet" href="og.css"><body><div class="og-minis">${minis}</div>${hog}<svg class="og-drops" viewBox="0 0 1200 630">${stream}${drops.map(drop).join('')}</svg><div class="og-words"><h1>All your sites. <span>One nose.</span></h1><p class="loud">Open source analytics you run yourself.</p><p>bloodhog.com</p></div></body></html>`)
