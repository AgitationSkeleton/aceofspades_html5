// A stand-in for https://aos.party (the community map repository) for the tests, so they never
// reach the real site: listing and search pages in the site's HTML shape, thumbnails, .vxl
// downloads. The maps are made up; the .vxl is the map SpadesX ships with (Border Hallway).
//   const mock = await startMock(port);  mock.hits: { path: count };  mock.close()
// Extra paths for the proxy checks: /download/9000/vxl (11 MB, over the cap), /download/9001/vxl
// (never answers), /download/9002/vxl (HTML, not a map), /thumbnail/BAD (text, not an image).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const VXL_FILE = path.join(ROOT, 'hostserver', 'spadesx', 'Resources', 'maps', 'Border_Hallway', 'Border_Hallway.vxl');
// a 2x1 PNG (thumbnail)
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGPQqDgRdcIGAAlJAscAtROwAAAAAElFTkSuQmCC', 'base64');

export const MAPS = [];
for (let i = 40; i >= 1; i--) {
  MAPS.push({ id: 2000 + i, title: `Test Map ${i}`, desc: i % 3 ? `Made up map number ${i}.` : '', tags: i % 2 ? ['Water damage \u{1F30A}'] : [], authors: [`Mapper ${i % 4}`], thumb: (0xA0000000 + i).toString(16).toUpperCase() });
}
MAPS.splice(3, 0, { id: 2100, title: 'Harbor Arena', desc: 'Bob&#039;s &amp; Ann&#039;s <b>harbor</b>', tags: ['Arena \u{1F3DF}\uFE0F', 'Glow \u{1F4A1}'], authors: ['Mock Author', 'Second Author'], thumb: 'C0FFEE01' });
const PER = 32;

const esc = (s) => String(s).replace(/&(?!#?\w+;)/g, '&amp;').replace(/</g, '&lt;');
function card(m) {
  return `<div class="col-md-3 d-flex">
	<div class="card mb-3 box-shadow flex-fill">
		<div class="zoom ratio" style="--bs-aspect-ratio: 47.58%;"><a href="/view/${m.id}"><img class="card-img-top p-2" src="/thumbnail/${m.thumb}"></a></div>
		<div class="card-body">
			<h5 class="card-title"><a href="/view/${m.id}">${esc(m.title)}</a></h5>
			${m.desc ? `<p class="card-text">${m.desc}</p>` : ''}${m.tags.map((t) => `<span class="badge bg-primary">${t}</span>`).join('\n')}
		</div>
		<div class="card-footer d-flex justify-content-between align-items-center">
			<a href="/view/${m.id}"><button type="button" class="btn btn-sm btn-outline-primary">View</button></a>
			<small class="text-muted text-truncate p-1">by
			${m.authors.map((a, i) => `<a href="/author/${i + 1}">${esc(a)}</a>`).join(', ')}</small>
		</div>
	</div>
</div>`;
}
function listing(page, q) {
  const all = q ? MAPS.filter((m) => `${m.title} ${m.authors.join(' ')}`.toLowerCase().includes(q.toLowerCase())) : MAPS;
  const pages = Math.ceil(all.length / PER);
  const items = all.slice((page - 1) * PER, page * PER);
  return `<!DOCTYPE html><html><head><title>All maps - mock</title></head><body>
    <div class="navbar"><span class="navbar-text mx-3">
                page ${page} of ${pages}, ${all.length} result${all.length === 1 ? '' : 's'}            </span>
    <form class="d-flex"><input class="form-control me-2" name="q" type="search" value="${esc(q || '')}"></form></div>
    <div class="container flex-fill album py-3"><div class="row">
${items.map(card).join('\n')}
    </div></div></body></html>`;
}

export function startMock(port = 0) {
  const hits = {};
  const vxl = fs.readFileSync(VXL_FILE);
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent((req.url || '/').split('?')[0]);
    hits[p] = (hits[p] || 0) + 1;
    let m;
    if (p === '/' || (m = /^\/(\d+)(?:\/(.*))?$/.exec(p))) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8' });
      res.end(listing(m ? +m[1] : 1, m?.[2] || ''));
    } else if (p === '/thumbnail/BAD') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('nope');
    } else if ((m = /^\/thumbnail\/([0-9A-F]+)$/.exec(p))) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': PNG.length });
      res.end(PNG);
    } else if (p === '/download/9000/vxl') {
      // over the cap, with no Content-Length (the proxy must count as it reads)
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      let left = 11;
      const more = () => { if (left-- <= 0) return res.end(); res.write(Buffer.alloc(1 << 20), more); };
      more();
    } else if (p === '/download/9001/vxl') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });   // and nothing more
    } else if (p === '/download/9002/vxl') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html>login</html>');
    } else if ((m = /^\/download\/(\d+)\/vxl$/.exec(p)) && MAPS.some((x) => x.id === +m[1])) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': vxl.length, 'Content-Disposition': 'attachment; filename="x.vxl"' });
      res.end(vxl);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/html' });
      res.end('not found');
    }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({
    port: server.address().port, hits,
    close: () => { server.closeAllConnections?.(); server.close(); },
  })));
}
