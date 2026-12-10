// Landing page de Fisioterapia Pélvica (para anúncios no Meta Ads e no Google Ads).
// Textos e configuração: bloco "fisioPelvica" do site/conteudo.json. Chamado pelo site/gerar.mjs.
//
// Pensada para tráfego pago:
// - página única, CSS embutido, sem frameworks: abre rápido no celular;
// - um só objetivo (WhatsApp), repetido no topo, no meio, no fim e numa barra fixa no celular;
// - Google Tag Manager opcional (o Pixel da Meta e o Google Ads entram por dentro do GTM),
//   com Modo de Consentimento do Google e aviso de cookies (LGPD);
// - eventos no dataLayer: lp_view, whatsapp_click, lp_scroll, consentimento_aceito;
// - guarda UTMs/fbclid/gclid da visita e (opcional) escreve a origem no fim da mensagem do WhatsApp.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = dirname(fileURLToPath(import.meta.url));

const svg = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${d}</svg>`;
const ICONES = {
  gestacao: svg('<circle cx="12" cy="4.5" r="2"/><path d="M10 21v-5l-1.5-1.5c0-3 1-6.5 3.5-6.5 2.2 0 3 1.7 3.2 3.2a4 4 0 0 1-1.2 7.8V21"/>'),
  posparto: svg('<circle cx="9" cy="7" r="3"/><path d="M4 20v-2a5 5 0 0 1 8.5-3.5"/><circle cx="17" cy="13" r="2"/><path d="M14 20a3 3 0 0 1 6 0"/>'),
  gota: svg('<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>'),
  coracao: svg('<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>'),
  flor: svg('<circle cx="12" cy="12" r="2.5"/><path d="M12 9.5C12 6 14 4 14 4s2 3-2 5.5zM14.5 12c3.5 0 5.5 2 5.5 2s-3 2-5.5-2zM12 14.5c0 3.5-2 5.5-2 5.5s-2-3 2-5.5zM9.5 12C6 12 4 10 4 10s3-2 5.5 2z"/>'),
  ciclo: svg('<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v4h-4"/>'),
  porta: svg('<path d="M6 21V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17"/><path d="M4 21h16"/><circle cx="14.5" cy="12" r=".8" fill="currentColor"/>'),
  conversa: svg('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>'),
  cadeado: svg('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  pilates: svg('<circle cx="12" cy="5" r="2"/><path d="M4 20h16M7 20l3-8h4l3 8M10 12l-3-2M14 12l3-2"/>'),
  escudo: svg('<path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z"/><path d="m9 12 2 2 4-4"/>'),
  pin: svg('<path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/>'),
  check: svg('<path d="m5 12 5 5 9-10"/>', ' stroke-width="2.5"'),
};

export function gerarFisioPelvica({ C, URL_SITE, ANO, esc, txt, campo, limpo, zapIcone, enderecoLinha }) {
  const L = C.fisioPelvica;
  if (!L || L.ativo === false) return null;

  const caminho = (L.caminho || '/fisioterapia-pelvica/').replace(/^\/?/, '/').replace(/\/?$/, '/');
  const canonical = `${URL_SITE}${caminho}`;
  const regiao = L.regiao || '';
  const P = L.profissional || {};
  const nomeProf = P.nome || '';
  const iniciais = nomeProf ? nomeProf.replace(/^(Dra?\.?\s+)/i, '').split(/\s+/).map((x) => x[0]).slice(0, 2).join('') : '';

  // WhatsApp: número desta página ou o do site. Sem número, o botão leva à página de contato.
  const num = (L.whatsapp || C.whatsapp || '').replace(/\D/g, '');
  const zapNum = num ? (num.startsWith('55') ? num : '55' + num) : '';
  const msg = L.whatsappMensagem || 'Olá! Vim pela página de fisioterapia pélvica.';
  const zapHref = zapNum ? `https://wa.me/${zapNum}?text=${encodeURIComponent(msg)}` : '/contato/';
  const gtm = (L.gtmId || '').trim();
  if (gtm && !/^GTM-[A-Z0-9]+$/.test(gtm)) throw new Error(`fisioPelvica.gtmId inválido: "${gtm}" (esperado algo como GTM-ABC1234)`);

  const cta = (pos, texto = 'Agendar avaliação pelo WhatsApp', cls = 'btn') =>
    `<a class="${cls}" href="${esc(zapHref)}"${zapNum ? ' target="_blank" rel="noopener"' : ''} data-cta="${pos}">${zapIcone}<span>${texto}</span></a>`;
  // *texto* no título vira destaque em turquesa.
  const titulo = txt(L.titulo || 'Fisioterapia pélvica').replace(/\*([^*]+)\*/g, '<em>$1</em>');
  const tituloLimpo = limpo((L.titulo || '').replace(/\*/g, ''));

  const fotoProf = (cls) => (P.foto
    ? `<img src="/assets/img/profissionais/${esc(P.foto)}" alt="${esc(nomeProf || 'Fisioterapeuta')}" width="680" height="850"${cls === 'hero' ? ' fetchpriority="high"' : ' loading="lazy"'}>`
    : `<div class="foto-vazia" aria-hidden="true">${esc(iniciais) || ''}<mark class="preencher">[PREENCHER: foto da fisioterapeuta]</mark></div>`);

  const pageTitle = `Fisioterapia pélvica${regiao ? ' em ' + regiao.replace(/\s*[–-]\s*[A-Z]{2}$/, '') : ''} | ${C.nomeCompleto}`;
  const desc = limpo(`${L.subtitulo || ''} Atendimento individual${regiao ? ' em ' + regiao : ''}. Agende sua avaliação pelo WhatsApp.`).slice(0, 160);
  const css = readFileSync(join(AQUI, 'fisio-pelvica.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*\n\s*/g, '\n');

  const ld = {
    '@context': 'https://schema.org', '@type': 'Physiotherapy', name: `${C.nomeCompleto} – Fisioterapia pélvica`,
    url: canonical, image: `${URL_SITE}/assets/img/og-image.jpg`, description: desc,
    ...(zapNum ? { telephone: `+${zapNum}` } : {}),
    ...(regiao ? { areaServed: regiao } : {}),
    ...(nomeProf ? { employee: { '@type': 'Person', name: nomeProf, jobTitle: 'Fisioterapeuta' } } : {}),
  };

  // Script da página (sem dependências). Os textos que vêm do JSON entram via JSON.stringify.
  const script = `
(function () {
  var w = window, d = document, dl = w.dataLayer = w.dataLayer || [];
  var CHAVES = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'fbclid', 'gclid', 'gbraid', 'wbraid'];
  var NUM = ${JSON.stringify(zapNum)}, MSG = ${JSON.stringify(msg)}, COM_ORIGEM = ${L.origemNaMensagem === false ? 'false' : 'true'};

  // 1) Origem da visita: guarda na sessão as UTMs e os IDs de clique (fbclid/gclid) do anúncio.
  var origem = {};
  try { origem = JSON.parse(sessionStorage.getItem('due_origem') || '{}'); } catch (e) {}
  var q = new URLSearchParams(location.search);
  if (CHAVES.some(function (k) { return q.get(k); })) {
    origem = {};
    CHAVES.forEach(function (k) { var v = q.get(k); if (v) origem[k] = v.slice(0, 120); });
    try { sessionStorage.setItem('due_origem', JSON.stringify(origem)); } catch (e) {}
  }
  function resumoOrigem() {
    var s = origem.utm_source || (origem.fbclid ? 'meta' : (origem.gclid || origem.gbraid || origem.wbraid) ? 'google' : '');
    if (!s) return '';
    return [s, origem.utm_medium, origem.utm_campaign, origem.utm_content].filter(Boolean).join(' / ');
  }
  dl.push(Object.assign({ event: 'lp_view', lp: 'fisio_pelvica' }, origem));

  // 2) Clique no WhatsApp: evento para o GTM (Pixel da Meta / conversão do Google Ads) e origem na mensagem.
  d.addEventListener('click', function (ev) {
    var a = ev.target.closest && ev.target.closest('[data-cta]');
    if (!a) return;
    var r = resumoOrigem();
    if (NUM) a.href = 'https://wa.me/' + NUM + '?text=' + encodeURIComponent(MSG + (COM_ORIGEM && r ? '\\n\\n(origem: ' + r + ')' : ''));
    dl.push(Object.assign({ event: 'whatsapp_click', lp: 'fisio_pelvica', cta_posicao: a.getAttribute('data-cta'), origem: r || 'direto' }, origem));
  });

  // 3) Rolagem: 50% e 90% da página (uma vez cada).
  var marcos = [50, 90];
  w.addEventListener('scroll', function () {
    var h = d.documentElement, p = (h.scrollTop + w.innerHeight) / h.scrollHeight * 100;
    while (marcos.length && p >= marcos[0]) dl.push({ event: 'lp_scroll', lp: 'fisio_pelvica', percentual: marcos.shift() });
  }, { passive: true });

  // 4) Barra fixa do celular: aparece quando o botão do topo sai da tela.
  var barra = d.querySelector('.barra'), heroBtn = d.querySelector('[data-cta="topo"]');
  if (barra && heroBtn && 'IntersectionObserver' in w) {
    var fim = d.querySelector('.final');
    var visiveis = new Set();
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) { e.isIntersecting ? visiveis.add(e.target) : visiveis.delete(e.target); });
      barra.classList.toggle('on', visiveis.size === 0);
    });
    io.observe(heroBtn); if (fim) io.observe(fim);
  }
${gtm ? `
  // 5) Aviso de cookies (LGPD). O GTM já carregou com consentimento negado; aqui a pessoa escolhe.
  var cx = d.querySelector('.cookies');
  function escolher(sim) {
    try { localStorage.setItem('due_cookies', sim ? 'sim' : 'nao'); } catch (e) {}
    if (sim) {
      gtag('consent', 'update', { ad_storage: 'granted', analytics_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted' });
      dl.push({ event: 'consentimento_aceito' });
    }
    cx.hidden = true;
  }
  var salvo = null; try { salvo = localStorage.getItem('due_cookies'); } catch (e) {}
  if (!salvo) cx.hidden = false;
  cx.querySelector('.sim').onclick = function () { escolher(true); };
  cx.querySelector('.nao').onclick = function () { escolher(false); };` : ''}
})();`;

  const consentimentoHead = gtm ? `
<script>
window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
gtag('consent', 'default', { ad_storage: 'denied', analytics_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', wait_for_update: 500 });
try { if (localStorage.getItem('due_cookies') === 'sim') { gtag('consent', 'update', { ad_storage: 'granted', analytics_storage: 'granted', ad_user_data: 'granted', ad_personalization: 'granted' }); dataLayer.push({ event: 'consentimento_aceito' }); } } catch (e) {}
</script>
<!-- Google Tag Manager -->
<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${gtm}');</script>
<!-- End Google Tag Manager -->` : `
<!-- Google Tag Manager: preencha "gtmId" em fisioPelvica (site/conteudo.json) e o código entra aqui sozinho, com o aviso de cookies. -->`;
  const gtmBody = gtm
    ? `<!-- Google Tag Manager (noscript) --><noscript><iframe src="https://www.googletagmanager.com/ns.html?id=${gtm}" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript><!-- End Google Tag Manager (noscript) -->`
    : '<!-- Google Tag Manager (noscript): entra aqui quando o gtmId for preenchido. -->';

  const html = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(pageTitle)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${canonical}">
${L.noindex === false ? '' : '<meta name="robots" content="noindex, follow">'}
<meta name="theme-color" content="#0b0b0b">
<meta property="og:type" content="website">
<meta property="og:locale" content="pt_BR">
<meta property="og:site_name" content="${esc(C.nomeCompleto)}">
<meta property="og:title" content="${esc(tituloLimpo || pageTitle)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${URL_SITE}/assets/img/og-image.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" type="image/png" href="/assets/img/favicon.png">
<link rel="apple-touch-icon" href="/assets/img/apple-touch-icon.png">
${C.googleSiteVerification ? `<meta name="google-site-verification" content="${esc(C.googleSiteVerification)}">` : ''}${consentimentoHead}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Nunito+Sans:opsz,wght@6..12,400;6..12,700;6..12,800&display=swap" rel="stylesheet">
<style>${css}</style>
<script type="application/ld+json">${JSON.stringify(ld)}</script>
</head>
<body>
${gtmBody}
<a class="pular" href="#conteudo">Pular para o conteúdo</a>
<header class="topo"><div class="in">
  <img src="/assets/img/logo-dark.png" alt="${esc(C.nomeCompleto)}" width="72" height="44">
  ${cta('cabecalho', 'WhatsApp', 'btn sm')}
</div></header>

<main id="conteudo">
<section class="hero"><div class="in hero-grade">
  <div>
    <p class="selo">${ICONES.pin}<span>Fisioterapia pélvica${regiao ? ' · ' + esc(regiao) : ''}</span></p>
    <h1>${titulo}</h1>
    <p class="sub">${txt(L.subtitulo)}</p>
    ${cta('topo')}
    <p class="nota">${(L.selosHero || []).map((s) => `<span>${ICONES.check}${txt(s)}</span>`).join('')}</p>
  </div>
  <div class="hero-prof"><figure>${fotoProf('hero')}<figcaption><b>${campo(nomeProf, 'nome da fisioterapeuta')}</b><span>Fisioterapeuta${P.registro ? ' · ' + esc(P.registro) : ''}</span></figcaption></figure></div>
</div></section>

<section class="sec"><div class="in dupla">
  <div>
    <p class="sobretitulo">Para começar</p>
    <h2>${txt(L.oQueE?.titulo || 'O que é fisioterapia pélvica')}</h2>
    ${(L.oQueE?.paragrafos || []).map((p) => `<p>${txt(p)}</p>`).join('')}
  </div>
  <div class="destaque">
    <h3>${txt(L.oQueE?.destaqueTitulo || '')}</h3>
    <ul class="checks">${(L.oQueE?.destaque || []).map((x) => `<li>${ICONES.check}<span>${txt(x)}</span></li>`).join('')}</ul>
  </div>
</div></section>

<section class="sec clara"><div class="in">
  <p class="sobretitulo">Quando procurar</p>
  <h2>Cuidado em diferentes fases da vida</h2>
  <p class="intro">A fisioterapia pélvica pode fazer parte do cuidado com a saúde em vários momentos. Alguns dos mais comuns:</p>
  <div class="cards">${(L.areas || []).map((a) => `
    <div class="card"><div class="ico">${ICONES[a.icone] || ICONES.check}</div><h3>${txt(a.titulo)}</h3><p>${txt(a.texto)}</p></div>`).join('')}
  </div>
  <p class="aviso">Cada caso é avaliado individualmente. As informações desta página são educativas e não substituem uma consulta.</p>
</div></section>

<section class="sec escura"><div class="in">
  <p class="sobretitulo">Como funciona</p>
  <h2>Do primeiro contato ao seu plano de cuidado</h2>
  <ol class="passos">${(L.passos || []).map((p) => `<li><h3>${txt(p.titulo)}</h3><p>${txt(p.texto)}</p></li>`).join('')}</ol>
  <div class="acoes">${cta('como-funciona', 'Tirar dúvidas pelo WhatsApp')}</div>
</div></section>

<section class="sec"><div class="in">
  <p class="sobretitulo">Seu conforto em primeiro lugar</p>
  <h2>Um atendimento pensado para você se sentir à vontade</h2>
  <div class="pilares">${(L.pilares || []).map((p) => `
    <div class="pilar">${ICONES[p.icone] || ICONES.escudo}<div><h3>${txt(p.titulo)}</h3><p>${txt(p.texto)}</p></div></div>`).join('')}
  </div>
</div></section>

<section class="sec clara" id="profissional"><div class="in prof">
  <div class="prof-foto">${fotoProf('secao')}</div>
  <div>
    <p class="sobretitulo">Quem vai te atender</p>
    <h2>${campo(nomeProf, 'nome da fisioterapeuta')}</h2>
    <span class="registro">Fisioterapeuta · ${campo(P.registro, 'CREFITO-8 nº')}</span>
    ${(P.bio || []).map((p) => `<p>${txt(p)}</p>`).join('')}
    ${(P.formacao || []).length ? `<ul class="tags">${P.formacao.map((f) => `<li>${txt(f)}</li>`).join('')}</ul>` : ''}
  </div>
</div></section>

<section class="sec"><div class="in estreito">
  <p class="sobretitulo">Dúvidas frequentes</p>
  <h2>Perguntas que costumamos receber</h2>
  <div class="faq">${(L.faq || []).map((f, i) => `
    <details${i === 0 ? ' open' : ''}><summary>${txt(f.p)}</summary><p>${txt(f.r)}</p></details>`).join('')}
  </div>
</div></section>

<section class="final"><div class="in">
  <h2>Quer entender se a fisioterapia pélvica faz sentido para você?</h2>
  <p>Chame no WhatsApp para tirar dúvidas, saber valores e horários e agendar sua avaliação.</p>
  ${cta('final')}
  <p class="nota"><span class="local">${ICONES.pin}<span>${enderecoLinha ? esc(enderecoLinha) : regiao ? esc(regiao) : campo('', 'endereço')}</span></span></p>
</div></section>
</main>

<footer class="rodape"><div class="in">
  <img src="/assets/img/logo-dark.png" alt="${esc(C.nomeCompleto)}" width="110" height="67" loading="lazy">
  <p><b>${esc(C.nomeCompleto)}</b> · Fisioterapia pélvica${regiao ? ' · ' + esc(regiao) : ''}</p>
  <p>Responsável técnica: ${campo(nomeProf, 'nome da fisioterapeuta')} · Fisioterapeuta · ${campo(P.registro, 'CREFITO-8 nº')}</p>
  ${enderecoLinha ? `<p>${esc(enderecoLinha)}</p>` : ''}
  <p><a href="/">Site do ${esc(C.nome)}</a> · <a href="/privacidade/">Política de privacidade</a></p>
  <p class="legal">As informações desta página têm caráter educativo e não substituem uma avaliação individual. © ${ANO} ${esc(C.nomeCompleto)}.</p>
</div></footer>

<div class="barra">${cta('barra-fixa')}</div>
${gtm ? `<div class="cookies" role="dialog" aria-label="Aviso de cookies" hidden>
  <p>Usamos cookies para medir as visitas e melhorar nossos anúncios. Você escolhe se aceita. Saiba mais na <a href="/privacidade/">política de privacidade</a>.</p>
  <div><button type="button" class="nao">Recusar</button><button type="button" class="sim">Aceitar</button></div>
</div>` : ''}
<script>${script}</script>
</body>
</html>`;

  return { caminho, html, noindex: L.noindex !== false, temGtm: !!gtm, temZap: !!zapNum };
}
