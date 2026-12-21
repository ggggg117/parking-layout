/**
 * GAS 版の E2E 用：Apps Script のウェブアプリを模したサーバー（npm run test:e2e:gas。本番では使わない）。
 *
 *   - http://localhost:PORT/ … script.google.com の外側のページ。アプリを sandbox の iframe で開く
 *     （属性は Apps Script の IFRAME モードと同じ）。iframe は別のオリジン（127.0.0.1）
 *   - /userCodeAppPanel … dist-gas/files/Code.gs の doGet() が返す index.html に、
 *     google.script.run の代わり（サーバーの関数を fetch で呼ぶ）を足したもの
 *   - /run/<関数名> … Code.gs の関数を、HtmlService の代わりを入れた vm の中で呼ぶ
 *
 * 貼り付けの間違いを試すため、/?corrupt=part3 で開くと、その part の最後を欠けさせて返す。
 */

import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { createContext, runInContext } from 'node:vm';

const ROOT = resolve(import.meta.dirname, '../..');
const FILES = join(ROOT, 'dist-gas/files');
const port = Number(process.argv[2] ?? '4174');

/** HtmlService.createHtmlOutputFromFile と、その出力（使う分だけ） */
interface Output {
  title: string;
  meta: Array<[string, string]>;
  getContent(): string;
  setTitle(t: string): Output;
  addMetaTag(name: string, content: string): Output;
}

function htmlOutput(content: string): Output {
  const out: Output = {
    title: '',
    meta: [],
    getContent: () => content,
    setTitle: (t) => {
      out.title = t;
      return out;
    },
    addMetaTag: (name, c) => {
      out.meta.push([name, c]);
      return out;
    },
  };
  return out;
}

const gs: Record<string, unknown> = {
  HtmlService: {
    createHtmlOutputFromFile: (name: string) =>
      htmlOutput(readFileSync(join(FILES, `${name}.html`), 'utf8')),
  },
};
createContext(gs);
runInContext(readFileSync(join(FILES, 'Code.gs'), 'utf8'), gs);

function callGs(fn: string, args: unknown[]): unknown {
  const f = gs[fn];
  if (typeof f !== 'function') throw new Error(`Code.gs に関数 ${fn} がありません`);
  return (f as (...a: unknown[]) => unknown)(...args);
}

const MOCK_RUN = `<script>
(function () {
  var corrupt = new URLSearchParams(location.search).get('corrupt') || '';
  function runner(ok, ng) {
    return new Proxy({}, {
      get: function (_, fn) {
        if (fn === 'withSuccessHandler') return function (h) { return runner(h, ng); };
        if (fn === 'withFailureHandler') return function (h) { return runner(ok, h); };
        return function () {
          var args = Array.prototype.slice.call(arguments);
          fetch('/run/' + String(fn) + '?corrupt=' + encodeURIComponent(corrupt), {
            method: 'POST', body: JSON.stringify(args)
          }).then(function (r) {
            return r.text().then(function (t) { if (!r.ok) throw new Error(t); return JSON.parse(t); });
          }).then(function (v) { if (ok) ok(v); }, function (e) { if (ng) ng(e); });
        };
      }
    });
  }
  window.google = { script: { run: runner(null, null) } };
})();
</script>`;

const SANDBOX =
  'allow-downloads allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-scripts';

createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  try {
    if (url.pathname === '/') {
      const out = callGs('doGet', []) as Output;
      const inner = `http://127.0.0.1:${String(port)}/userCodeAppPanel${url.search}`;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><meta charset="utf-8"><title>${out.title}</title>
<style>html,body{margin:0;height:100%}iframe{position:fixed;inset:0;width:100%;height:100%;border:0}</style>
</head><body><iframe sandbox="${SANDBOX}" src="${inner}"></iframe></body></html>`);
      return;
    }
    if (url.pathname === '/userCodeAppPanel') {
      const out = callGs('doGet', []) as Output;
      const meta = out.meta.map(([n, c]) => `<meta name="${n}" content="${c}">`).join('');
      const html = out.getContent().replace('<head>', `<head>${meta}${MOCK_RUN}`);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (url.pathname.startsWith('/run/') && req.method === 'POST') {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => {
        try {
          const args = JSON.parse(body) as unknown[];
          let v = callGs(url.pathname.slice('/run/'.length), args);
          if (typeof v === 'string' && args[0] === url.searchParams.get('corrupt')) {
            v = v.slice(0, Math.floor(v.length * 0.9));
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(v));
        } catch (e) {
          res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
          res.end(e instanceof Error ? e.message : String(e));
        }
      });
      return;
    }
    res.writeHead(404).end();
  } catch (e) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(e instanceof Error ? e.message : String(e));
  }
}).listen(port, () => {
  console.log(`GAS の模擬サーバー：http://localhost:${String(port)}/`);
});
