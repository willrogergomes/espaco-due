// Gera o site institucional + copia o app para a pasta "publicar/".
// Uso: node site/gerar.mjs   (o "npx wrangler deploy" já roda isto sozinho)
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gerarFisioPelvica } from './lp/fisio-pelvica.mjs';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');
const SAIDA = join(RAIZ, 'publicar');
const C = JSON.parse(readFileSync(join(RAIZ, 'site', 'conteudo.json'), 'utf8'));
const URL_SITE = C.siteUrl.replace(/\/$/, '');
const ANO = new Date().getFullYear();

// ------------------------------------------------------------- utilidades
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RE_PH = /\[(PREENCHER|CONFIRMAR)[^\]]*\]/g;
/** Texto para a página: destaca [PREENCHER ...] em laranja. */
const txt = (s) => esc(s).replace(RE_PH, (m) => `<mark class="preencher">${m}</mark>`);
/** Campo obrigatório: se vazio, mostra o aviso. */
const campo = (v, rotulo) => (v ? txt(v) : `<mark class="preencher">[PREENCHER: ${esc(rotulo)}]</mark>`);
/** Texto limpo para meta tags/Google (sem marcações). */
const limpo = (s) => String(s ?? '').replace(RE_PH, '').replace(/\s+/g, ' ').trim();
const temPH = (s) => !s || /\[(PREENCHER|CONFIRMAR)/.test(s);

const E = C.endereco || {};
const enderecoLinha = [E.rua && `${E.rua}${E.numero ? ', ' + E.numero : ''}${E.complemento ? ' – ' + E.complemento : ''}`, E.bairro, E.cidade && `${E.cidade}${E.uf ? ' – ' + E.uf : ''}`, E.cep].filter(Boolean).join(' · ');
const cidadeUF = E.cidade ? `${E.cidade}${E.uf ? ' – ' + E.uf : ''}` : '';
const zap = (C.whatsapp || '').replace(/\D/g, '');
const zapLink = zap ? `https://wa.me/${zap.startsWith('55') ? zap : '55' + zap}?text=${encodeURIComponent(C.whatsappMensagem || '')}` : '/contato/';
const insta = (C.instagram || '').replace(/^@/, '').replace(/^https?:\/\/(www\.)?instagram\.com\//, '').replace(/\/$/, '');
const instaLink = insta ? `https://instagram.com/${insta}` : '';
const feedInsta = (C.instagramFeed || '').trim();
const mapsBusca = enderecoLinha ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(C.nomeCompleto + ', ' + enderecoLinha)}` : '';

const profs = C.profissionais.map((p, i) => ({ ...p, nomeExib: p.nome || `Profissional ${i + 1}` }));

const ico = {
  zap: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3z"/></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>',
  tel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 5a2 2 0 0 1 2-2"/></svg>',
  mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  insta: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>',
};

// ------------------------------------------------------- dados p/ Google
function negocioLD() {
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'ExerciseGym',
    '@id': `${URL_SITE}/#estudio`,
    name: C.nomeCompleto,
    description: limpo(C.descricaoCurta),
    url: `${URL_SITE}/`,
    image: `${URL_SITE}/assets/img/og-image.jpg`,
    logo: `${URL_SITE}/assets/img/logo-light.png`,
  };
  if (C.telefone || zap) ld.telephone = C.telefone || `+${zap.startsWith('55') ? zap : '55' + zap}`;
  if (C.email) ld.email = C.email;
  if (E.rua && E.cidade) {
    ld.address = {
      '@type': 'PostalAddress',
      streetAddress: [E.rua, E.numero, E.complemento].filter(Boolean).join(', '),
      addressLocality: E.cidade, addressRegion: E.uf || undefined, postalCode: E.cep || undefined,
      addressCountry: 'BR',
    };
    if (E.bairro) ld.address.streetAddress += ` – ${E.bairro}`;
  }
  if (instaLink) ld.sameAs = [instaLink];
  const equipe = profs.filter((p) => p.nome).map((p) => ({ '@type': 'Person', name: p.nome, jobTitle: limpo(p.cargo), url: `${URL_SITE}/profissionais/${p.slug}/` }));
  if (equipe.length) ld.employee = equipe;
  return ld;
}
const migalhas = (itens) => ({
  '@context': 'https://schema.org', '@type': 'BreadcrumbList',
  itemListElement: [['Início', '/'], ...itens].map(([n, u], i) => ({ '@type': 'ListItem', position: i + 1, name: n, item: `${URL_SITE}${u}` })),
});

// ----------------------------------------------------------------- layout
const NAV = [['/', 'Início'], ['/sobre/', 'Sobre'], ['/modalidades/', 'Modalidades'], ['/espaco/', 'O Espaço'], ['/profissionais/', 'Profissionais'], ['/contato/', 'Contato']];

function pagina({ caminho, titulo, descricao, corpo, ld = [], tipoOG = 'website', imagem, semIndex = false }) {
  const tituloFinal = caminho === '/' ? titulo : `${titulo} | ${C.nomeCompleto}`;
  const canonical = `${URL_SITE}${caminho}`;
  const img = imagem || `${URL_SITE}/assets/img/og-image.jpg`;
  const desc = limpo(descricao).slice(0, 160);
  const navAtivo = (u) => (u === '/' ? caminho === '/' : caminho.startsWith(u));
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(tituloFinal)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${canonical}">
${semIndex ? '<meta name="robots" content="noindex">' : ''}
<meta name="theme-color" content="#111111">
<meta property="og:type" content="${tipoOG}">
<meta property="og:locale" content="pt_BR">
<meta property="og:site_name" content="${esc(C.nomeCompleto)}">
<meta property="og:title" content="${esc(tituloFinal)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${img}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" type="image/png" href="/assets/img/favicon.png">
<link rel="apple-touch-icon" href="/assets/img/apple-touch-icon.png">
${C.googleSiteVerification ? `<meta name="google-site-verification" content="${esc(C.googleSiteVerification)}">` : ''}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Nunito+Sans:opsz,wght@6..12,400;6..12,600;6..12,700;6..12,800&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/site.css">
${C.adsenseClient ? `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${esc(C.adsenseClient)}" crossorigin="anonymous"></script>` : ''}
${ld.map((x) => `<script type="application/ld+json">${JSON.stringify(x)}</script>`).join('\n')}
</head>
<body>
<a class="pular" href="#conteudo">Pular para o conteúdo</a>
<header class="topo">
  <div class="topo-in">
    <a href="/" class="marca" aria-label="${esc(C.nomeCompleto)} – início"><img src="/assets/img/logo-dark.png" alt="${esc(C.nomeCompleto)}" width="120" height="73"></a>
    <input type="checkbox" id="menu" class="menu-chk" aria-label="Abrir menu">
    <label for="menu" class="menu-btn" aria-hidden="true"><span></span><span></span><span></span></label>
    <nav class="menu" aria-label="Principal">
      ${NAV.map(([u, n]) => `<a href="${u}"${navAtivo(u) ? ' aria-current="page"' : ''}>${n}</a>`).join('')}
      <a href="/app/" class="btn sm">Área do aluno</a>
    </nav>
  </div>
</header>
<main id="conteudo">
${corpo}
</main>
<footer class="rodape">
  <div class="rodape-in">
    <div>
      <img src="/assets/img/logo-dark.png" alt="${esc(C.nomeCompleto)}" width="150" height="91" loading="lazy">
      <p>${txt(C.slogan)}</p>
    </div>
    <div>
      <h2>Contato</h2>
      <ul class="info">
        <li>${ico.pin}<span>${enderecoLinha ? esc(enderecoLinha) : campo('', 'endereço')}</span></li>
        <li>${ico.tel}<span>${campo(C.telefone || (zap && C.whatsapp), 'telefone')}</span></li>
        ${C.email ? `<li>${ico.mail}<a href="mailto:${esc(C.email)}">${esc(C.email)}</a></li>` : ''}
        ${instaLink ? `<li>${ico.insta}<a href="${instaLink}" rel="noopener" target="_blank">@${esc(insta)}</a></li>` : ''}
      </ul>
    </div>
    <div>
      <h2>Navegação</h2>
      <ul class="links">
        ${NAV.map(([u, n]) => `<li><a href="${u}">${n}</a></li>`).join('')}
        <li><a href="/app/">Área do aluno</a></li>
        <li><a href="/privacidade/">Política de privacidade</a></li>
      </ul>
    </div>
  </div>
  <p class="copy">© ${ANO} ${esc(C.nomeCompleto)}. Todos os direitos reservados.</p>
</footer>
<a class="zap-flutuante" href="${zapLink}" ${zap ? 'target="_blank" rel="noopener"' : ''} aria-label="Fale pelo WhatsApp">${ico.zap}</a>
</body>
</html>`;
}

// ------------------------------------------------------------- blocos
const ctaFinal = () => `
<section class="faixa-cta">
  <div class="sec-in">
    <h2>Que tal começar com uma aula experimental?</h2>
    <p>Venha conhecer o estúdio, as profissionais e o método. A gente te ajuda a escolher a turma ideal.</p>
    <div class="acoes"><a class="btn" href="${zapLink}" ${zap ? 'target="_blank" rel="noopener"' : ''}>${ico.zap} Agendar pelo WhatsApp</a></div>
  </div>
</section>`;

const cartaoProf = (p) => `
<a class="prof" href="/profissionais/${p.slug}/">
  ${p.foto ? `<img src="/assets/img/profissionais/${esc(p.foto)}" alt="${esc(p.nomeExib)}" loading="lazy" width="320" height="320">` : `<div class="foto-vazia" aria-hidden="true">${esc(p.nomeExib.split(' ').map((x) => x[0]).slice(0, 2).join(''))}</div>`}
  <h3>${campo(p.nome, 'nome da profissional')}</h3>
  <p class="cargo">${txt(p.cargo)}${p.registro ? ` · ${esc(p.registro)}` : ''}</p>
  ${p.resumo ? `<p>${txt(p.resumo)}</p>` : ''}
  <span class="mais">Conhecer ›</span>
</a>`;

// Feed do Instagram: o HTML vem pronto (título e botão de seguir) e um script pequeno busca as
// últimas publicações no Worker depois que a página carrega. As fotos continuam hospedadas no
// Instagram. Sem token/feed, fica só o botão de seguir (ou a seção some, se não houver @).
const secaoInstagram = () => (!feedInsta && !instaLink) ? '' : `
<section class="sec clara insta" id="instagram"${instaLink ? '' : ' hidden'}${feedInsta ? ` data-feed="${esc(feedInsta)}"` : ''}>
  <div class="sec-in">
    <p class="sobretitulo">Instagram</p>
    <h2>O dia a dia do estúdio</h2>
    <div class="insta-grade"></div>
    <div class="acoes"><a class="btn insta-seguir" href="${instaLink || 'https://www.instagram.com/'}" target="_blank" rel="noopener">${ico.insta}<span>${insta ? `Siga @${esc(insta)}` : 'Siga no Instagram'}</span></a></div>
  </div>
</section>${feedInsta ? `
<script>
addEventListener('load', () => {
  const s = document.getElementById('instagram'), g = s.querySelector('.insta-grade');
  fetch(s.dataset.feed).then((r) => (r.ok ? r.json() : null)).then((d) => {
    const posts = ((d && d.posts) || []).filter((p) => /^https:\\/\\/(www\\.)?instagram\\.com\\//.test(p.link) && /^https:\\/\\//.test(p.img)).slice(0, 8);
    if (posts.length < 3) return;
    for (const p of posts) {
      const a = document.createElement('a');
      a.href = p.link; a.target = '_blank'; a.rel = 'noopener';
      a.className = 'insta-item ' + (p.tipo || 'foto');
      a.setAttribute('aria-label', (p.tipo === 'video' ? 'Vídeo' : 'Foto') + ' no Instagram' + (p.legenda ? ': ' + p.legenda : ''));
      const i = new Image(320, 320);
      i.src = p.img; i.alt = ''; i.loading = 'lazy'; i.decoding = 'async';
      i.onerror = () => a.remove();
      a.append(i); g.append(a);
    }
${insta ? '' : `    if (d.usuario) {
      const b = s.querySelector('.insta-seguir');
      b.href = 'https://www.instagram.com/' + d.usuario + '/'; b.lastChild.textContent = 'Siga @' + d.usuario;
    }
`}    s.hidden = false;
  }).catch(() => {});
});
</script>` : ''}`;

// ------------------------------------------------------------- páginas
const paginas = {};

paginas['/'] = pagina({
  caminho: '/',
  titulo: `${C.nomeCompleto}${cidadeUF ? ' em ' + E.cidade : ''}: aulas de Pilates em aparelhos e solo`,
  descricao: `${C.descricaoCurta}${cidadeUF ? ' Em ' + cidadeUF + '.' : ''} Agende sua aula experimental.`,
  ld: [negocioLD(), {
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: C.faq.filter((f) => !temPH(f.r)).map((f) => ({ '@type': 'Question', name: f.p, acceptedAnswer: { '@type': 'Answer', text: limpo(f.r) } })),
  }],
  corpo: `
<section class="hero">
  <div class="hero-in">
    <img class="hero-logo" src="/assets/img/logo-dark.png" alt="${esc(C.nomeCompleto)}" width="420" height="256">
    <h1>${txt(C.slogan)}</h1>
    <p>${txt(C.descricaoCurta)}${cidadeUF ? ` Em ${esc(cidadeUF)}.` : ''}</p>
    <div class="acoes">
      <a class="btn" href="${zapLink}" ${zap ? 'target="_blank" rel="noopener"' : ''}>${ico.zap} Agende uma aula experimental</a>
      <a class="btn claro" href="/app/">Área do aluno</a>
    </div>
  </div>
</section>

<section class="sec">
  <div class="sec-in">
    <p class="sobretitulo">Por que fazer Pilates</p>
    <h2>Um corpo mais forte, flexível e consciente</h2>
    <div class="grade g4">
      <div class="beneficio"><h3>Postura</h3><p>Fortalece a musculatura que sustenta a coluna e ajuda a corrigir vícios posturais.</p></div>
      <div class="beneficio"><h3>Força e tônus</h3><p>Trabalha o corpo todo, com foco no centro de força: abdômen, lombar e quadril.</p></div>
      <div class="beneficio"><h3>Flexibilidade</h3><p>Alonga e dá mobilidade às articulações, com movimentos controlados e seguros.</p></div>
      <div class="beneficio"><h3>Bem-estar</h3><p>Respiração e concentração ajudam a reduzir o estresse e melhorar a qualidade de vida.</p></div>
    </div>
  </div>
</section>

<section class="sec clara">
  <div class="sec-in">
    <p class="sobretitulo">Modalidades</p>
    <h2>Aulas para cada momento da sua vida</h2>
    <div class="grade g2">
      ${C.modalidades.map((m) => `<a class="cartao" href="/modalidades/#${m.id}"><h3>${esc(m.nome)}</h3><p>${txt(m.resumo)}</p><span class="mais">Saiba mais ›</span></a>`).join('')}
    </div>
  </div>
</section>

<section class="sec">
  <div class="sec-in">
    <p class="sobretitulo">Nossa equipe</p>
    <h2>Profissionais que acompanham você de perto</h2>
    <div class="grade g3">${profs.map(cartaoProf).join('')}</div>
  </div>
</section>

<section class="sec escura">
  <div class="sec-in">
    <p class="sobretitulo">Como funciona</p>
    <h2>Do primeiro contato à sua turma</h2>
    <ol class="passos">
      <li><b>Aula experimental</b><span>Você conhece o estúdio e conta seus objetivos para a profissional.</span></li>
      <li><b>Escolha da turma</b><span>Pelo app do Espaço Due, você vê os horários com vaga e se inscreve.</span></li>
      <li><b>Lembretes no celular</b><span>O app avisa antes de cada aula e traz as novidades do estúdio.</span></li>
    </ol>
    <div class="acoes"><a class="btn" href="/app/">Abrir o app do aluno</a></div>
  </div>
</section>

${secaoInstagram()}

<section class="sec">
  <div class="sec-in estreito">
    <p class="sobretitulo">Dúvidas frequentes</p>
    <h2>Perguntas e respostas</h2>
    <div class="faq">${C.faq.map((f) => `<details><summary>${esc(f.p)}</summary><p>${txt(f.r)}</p></details>`).join('')}</div>
  </div>
</section>
${ctaFinal()}`,
});

paginas['/sobre/'] = pagina({
  caminho: '/sobre/',
  titulo: C.sobre.titulo,
  descricao: C.sobre.paragrafos.map(limpo).join(' '),
  ld: [migalhas([['Sobre', '/sobre/']])],
  corpo: `
<section class="cab"><div class="sec-in"><h1>${esc(C.sobre.titulo)}</h1><p>${txt(C.slogan)}</p></div></section>
<section class="sec"><div class="sec-in estreito texto">
  ${C.sobre.paragrafos.map((p) => `<p>${txt(p)}</p>`).join('')}
</div></section>
<section class="sec clara"><div class="sec-in">
  <h2>O que nos guia</h2>
  <div class="grade g3">${C.sobre.valores.map((v) => `<div class="beneficio"><h3>${esc(v.titulo)}</h3><p>${txt(v.texto)}</p></div>`).join('')}</div>
</div></section>
<section class="sec"><div class="sec-in estreito texto">
  <h2>O método Pilates</h2>
  <p>Criado por Joseph Pilates no início do século XX, o método une força, alongamento e respiração em exercícios de baixo impacto. Os princípios de concentração, controle, centro, fluidez, precisão e respiração fazem de cada aula um trabalho completo para corpo e mente.</p>
  <p>Por ser adaptável, o Pilates pode ser praticado por pessoas de todas as idades e condicionamentos, desde quem quer sair do sedentarismo até atletas que buscam desempenho.</p>
</div></section>
${ctaFinal()}`,
});

paginas['/modalidades/'] = pagina({
  caminho: '/modalidades/',
  titulo: 'Modalidades de Pilates',
  descricao: `Conheça as modalidades do ${C.nomeCompleto}: ${C.modalidades.map((m) => m.nome).join(', ')}.`,
  ld: [migalhas([['Modalidades', '/modalidades/']]), ...C.modalidades.filter((m) => !temPH(m.texto)).map((m) => ({
    '@context': 'https://schema.org', '@type': 'Service', name: m.nome, description: limpo(m.texto), provider: { '@id': `${URL_SITE}/#estudio` },
    url: `${URL_SITE}/modalidades/#${m.id}`,
  }))],
  corpo: `
<section class="cab"><div class="sec-in"><h1>Modalidades</h1><p>Escolha a aula que combina com seus objetivos. Na dúvida, a gente te ajuda na aula experimental.</p>
  <nav class="indice">${C.modalidades.map((m) => `<a href="#${m.id}">${esc(m.nome)}</a>`).join('')}</nav></div></section>
${C.modalidades.map((m, i) => `
<section class="sec ${i % 2 ? 'clara' : ''}" id="${m.id}"><div class="sec-in estreito texto">
  <h2>${esc(m.nome)}</h2>
  <p class="lead">${txt(m.resumo)}</p>
  <p>${txt(m.texto)}</p>
  ${m.beneficios?.length ? `<ul class="checks">${m.beneficios.map((b) => `<li>${ico.check}${txt(b)}</li>`).join('')}</ul>` : ''}
</div></section>`).join('')}
${ctaFinal()}`,
});

// Página "O Espaço": fotos do ambiente e os aparelhos, tudo vindo de conteudo.json (seção "espaco").
const ESP = C.espaco;
const fotoEspaco = (arquivo, alt, w, h) => arquivo
  ? `<img src="/assets/img/espaco/${esc(arquivo)}" alt="${esc(alt)}" loading="lazy" width="${w}" height="${h}">`
  : `<div class="foto-reservada"><span>${esc(alt)}</span><mark class="preencher">[PREENCHER: foto]</mark></div>`;
if (ESP) paginas['/espaco/'] = pagina({
  caminho: '/espaco/',
  titulo: `${ESP.titulo}: estrutura e aparelhos de Pilates`,
  descricao: `Conheça o ${C.nomeCompleto} e os aparelhos usados nas aulas: ${ESP.equipamentos.map((e) => e.nome).join(', ')}.`,
  imagem: ((f) => f && `${URL_SITE}/assets/img/espaco/${f.foto}`)([...ESP.fotos, ...ESP.equipamentos].find((x) => x.foto)) || undefined,
  ld: [migalhas([[ESP.titulo, '/espaco/']])],
  corpo: `
<section class="cab"><div class="sec-in"><h1>${esc(ESP.titulo)}</h1><p>${txt(ESP.subtitulo)}</p>
  <nav class="indice">${ESP.equipamentos.map((e) => `<a href="#${e.id}">${esc(e.nome)}</a>`).join('')}</nav></div></section>
<section class="sec"><div class="sec-in">
  <div class="estreito texto">${ESP.paragrafos.map((p) => `<p>${txt(p)}</p>`).join('')}</div>
  ${ESP.fotos?.length ? `<div class="galeria">${ESP.fotos.map((f) => `<figure>${fotoEspaco(f.foto, f.legenda, 800, 600)}${f.foto && f.legenda ? `<figcaption>${esc(f.legenda)}</figcaption>` : ''}</figure>`).join('')}</div>` : ''}
</div></section>
<section class="sec clara"><div class="sec-in">
  <p class="sobretitulo">Estrutura</p>
  <h2>Nossos aparelhos</h2>
  <div class="equipamentos">
  ${ESP.equipamentos.map((e) => `
  <article class="equip" id="${e.id}">
    ${fotoEspaco(e.foto, e.nome, 800, 600)}
    <div class="texto">
      <h3>${esc(e.nome)}</h3>
      <p><b>O que é:</b> ${txt(e.oQueE)}</p>
      <p><b>Para que serve:</b> ${txt(e.uso)}</p>
      ${e.beneficios?.length ? `<ul class="checks">${e.beneficios.map((b) => `<li>${ico.check}${txt(b)}</li>`).join('')}</ul>` : ''}
    </div>
  </article>`).join('')}
  </div>
</div></section>
${ctaFinal()}`,
});

paginas['/profissionais/'] = pagina({
  caminho: '/profissionais/',
  titulo: 'Profissionais',
  descricao: `Conheça a equipe do ${C.nomeCompleto}${profs.some((p) => p.nome) ? ': ' + profs.filter((p) => p.nome).map((p) => p.nome).join(', ') : ''}.`,
  ld: [migalhas([['Profissionais', '/profissionais/']])],
  corpo: `
<section class="cab"><div class="sec-in"><h1>Nossas profissionais</h1><p>Formação sólida e atenção a cada detalhe do seu movimento.</p></div></section>
<section class="sec"><div class="sec-in"><div class="grade g3">${profs.map(cartaoProf).join('')}</div></div></section>
${ctaFinal()}`,
});

for (const p of profs) {
  const pInsta = (p.instagram || '').replace(/^@/, '');
  paginas[`/profissionais/${p.slug}/`] = pagina({
    caminho: `/profissionais/${p.slug}/`,
    titulo: `${p.nomeExib}, ${limpo(p.cargo)}`,
    descricao: limpo(p.resumo) || `${p.nomeExib}, ${limpo(p.cargo)} no ${C.nomeCompleto}. ${p.bio.map(limpo).join(' ')}`,
    tipoOG: 'profile',
    imagem: p.foto ? `${URL_SITE}/assets/img/profissionais/${p.foto}` : undefined,
    ld: [migalhas([['Profissionais', '/profissionais/'], [p.nomeExib, `/profissionais/${p.slug}/`]]), ...(p.nome ? [{
      '@context': 'https://schema.org', '@type': 'Person', name: p.nome, jobTitle: limpo(p.cargo),
      worksFor: { '@id': `${URL_SITE}/#estudio` }, url: `${URL_SITE}/profissionais/${p.slug}/`,
      ...(p.foto ? { image: `${URL_SITE}/assets/img/profissionais/${p.foto}` } : {}),
      ...(pInsta ? { sameAs: [`https://instagram.com/${pInsta}`] } : {}),
    }] : [])],
    corpo: `
<section class="cab"><div class="sec-in"><a class="voltar" href="/profissionais/">‹ Profissionais</a></div></section>
<section class="sec"><div class="sec-in perfil">
  ${p.foto ? `<img class="perfil-foto" src="/assets/img/profissionais/${esc(p.foto)}" alt="${esc(p.nomeExib)}" width="400" height="400">` : `<div class="perfil-foto foto-vazia">${esc(p.nomeExib.split(' ').map((x) => x[0]).slice(0, 2).join(''))}</div>`}
  <div class="texto">
    <h1>${campo(p.nome, 'nome da profissional')}</h1>
    <p class="cargo">${txt(p.cargo)}${p.registro ? ` · ${esc(p.registro)}` : ` · ${campo('', 'registro (CREFITO/CREF), se quiser mostrar')}`}</p>
    ${p.bio.map((b) => `<p>${txt(b)}</p>`).join('')}
    ${p.formacao?.length ? `<h2>Formação</h2><ul class="checks">${p.formacao.map((f) => `<li>${ico.check}${txt(f)}</li>`).join('')}</ul>` : ''}
    ${p.especialidades?.length ? `<h2>Especialidades</h2><ul class="tags">${p.especialidades.map((f) => `<li>${txt(f)}</li>`).join('')}</ul>` : ''}
    ${pInsta ? `<p><a href="https://instagram.com/${esc(pInsta)}" target="_blank" rel="noopener">${ico.insta} @${esc(pInsta)}</a></p>` : ''}
    <div class="acoes"><a class="btn" href="${zapLink}" ${zap ? 'target="_blank" rel="noopener"' : ''}>${ico.zap} Agendar aula</a></div>
  </div>
</div></section>`,
  });
}

paginas['/contato/'] = pagina({
  caminho: '/contato/',
  titulo: 'Contato e localização',
  descricao: `Fale com o ${C.nomeCompleto}${enderecoLinha ? '. Endereço: ' + enderecoLinha : ''}. Agende sua aula experimental pelo WhatsApp.`,
  ld: [migalhas([['Contato', '/contato/']]), negocioLD()],
  corpo: `
<section class="cab"><div class="sec-in"><h1>Contato</h1><p>Tire suas dúvidas ou agende uma aula experimental.</p></div></section>
<section class="sec"><div class="sec-in contato">
  <div class="cartao">
    <ul class="info grande">
      <li>${ico.pin}<div><b>Endereço</b><span>${enderecoLinha ? esc(enderecoLinha) : campo('', 'endereço completo')}</span>${mapsBusca ? `<a href="${mapsBusca}" target="_blank" rel="noopener">Abrir no Google Maps ›</a>` : ''}</div></li>
      <li>${ico.zap}<div><b>WhatsApp</b><span>${zap ? `<a href="${zapLink}" target="_blank" rel="noopener">${esc(C.whatsapp)}</a>` : campo('', 'WhatsApp')}</span></div></li>
      <li>${ico.tel}<div><b>Telefone</b><span>${campo(C.telefone, 'telefone')}</span></div></li>
      <li>${ico.mail}<div><b>E-mail</b><span>${C.email ? `<a href="mailto:${esc(C.email)}">${esc(C.email)}</a>` : campo('', 'e-mail')}</span></div></li>
      <li>${ico.insta}<div><b>Instagram</b><span>${instaLink ? `<a href="${instaLink}" target="_blank" rel="noopener">@${esc(insta)}</a>` : campo('', 'Instagram')}</span></div></li>
      <li>${ico.clock}<div><b>Horário de funcionamento</b>${C.horarios.map((h) => `<span>${esc(h.dias)}: ${campo(h.horas, 'horário')}</span>`).join('')}</div></li>
    </ul>
    <a class="btn" href="${zapLink}" ${zap ? 'target="_blank" rel="noopener"' : ''}>${ico.zap} Chamar no WhatsApp</a>
  </div>
  ${enderecoLinha ? `<iframe class="mapa" title="Mapa do ${esc(C.nomeCompleto)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="https://www.google.com/maps?q=${encodeURIComponent(C.nomeCompleto + ', ' + enderecoLinha)}&output=embed"></iframe>` : `<div class="mapa vazio"><mark class="preencher">[O mapa aparece aqui quando o endereço for preenchido]</mark></div>`}
</div></section>`,
});

paginas['/privacidade/'] = pagina({
  caminho: '/privacidade/',
  titulo: 'Política de privacidade',
  descricao: `Como o ${C.nomeCompleto} trata os dados pessoais de visitantes do site e usuários do app, de acordo com a LGPD.`,
  ld: [migalhas([['Política de privacidade', '/privacidade/']])],
  corpo: `
<section class="cab"><div class="sec-in"><h1>Política de privacidade</h1><p>Atualizada em ${new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}.</p></div></section>
<section class="sec"><div class="sec-in estreito texto">
  <p>Esta política explica como o ${esc(C.nomeCompleto)} coleta, usa e protege dados pessoais neste site e no app do aluno, em conformidade com a Lei Geral de Proteção de Dados (Lei nº 13.709/2018).</p>
  <h2>Dados que coletamos</h2>
  <ul>
    <li><b>App do aluno:</b> nome, e-mail, telefone (opcional), turmas em que você está inscrito(a) e o identificador do aparelho para envio de notificações, se você ativar.</li>
    <li><b>Contato:</b> as informações que você nos envia por WhatsApp, telefone ou e-mail.</li>
    <li><b>Navegação no site:</b> dados técnicos como páginas visitadas, tipo de navegador e endereço IP, que podem ser coletados por cookies de terceiros.</li>
  </ul>
  <h2>Para que usamos</h2>
  <ul>
    <li>Gerenciar suas inscrições nas turmas e enviar lembretes de aula e avisos do estúdio.</li>
    <li>Responder seus contatos e agendar aulas.</li>
    <li>Melhorar o site e, quando aplicável, exibir anúncios.</li>
  </ul>
  <h2>Cookies e anúncios</h2>
  <p>Este site pode exibir anúncios do Google AdSense. O Google e seus parceiros usam cookies para mostrar anúncios com base nas suas visitas a este e a outros sites. Você pode desativar a publicidade personalizada nas <a href="https://adssettings.google.com" target="_blank" rel="noopener">Configurações de anúncios do Google</a>. Saiba mais em <a href="https://policies.google.com/technologies/ads?hl=pt-BR" target="_blank" rel="noopener">Como o Google usa cookies em publicidade</a>.</p>
${C.fisioPelvica?.ativo !== false && C.fisioPelvica?.gtmId ? `<h2>Anúncios e medição</h2>
  <p>Algumas páginas, como a de fisioterapia pélvica, usam o Google Tag Manager para medir visitas e o resultado de anúncios no Google e na Meta (Facebook e Instagram). Esses cookies só são ativados se você aceitar no aviso que aparece na página. Também guardamos, só durante a visita, de qual anúncio ou campanha você veio, e essa origem pode ir no texto da mensagem quando você nos chama no WhatsApp. Nenhuma informação de saúde é enviada a essas plataformas.</p>
  ` : ''}<h2>Com quem compartilhamos</h2>
  <p>Usamos serviços de terceiros para funcionar: Google Firebase (login, banco de dados e notificações do app), Cloudflare (hospedagem), Instagram (as fotos da seção do Instagram na página inicial são carregadas direto dos servidores da Meta) e, quando ativo, Google AdSense. Não vendemos seus dados.</p>
  <h2>Seus direitos</h2>
  <p>Você pode pedir acesso, correção ou exclusão dos seus dados a qualquer momento pelo contato ${C.email ? `<a href="mailto:${esc(C.email)}">${esc(C.email)}</a>` : campo('', 'e-mail para pedidos de privacidade')}.</p>
  <h2>Contato</h2>
  <p>${esc(C.nomeCompleto)}${enderecoLinha ? ' · ' + esc(enderecoLinha) : ''}.</p>
</div></section>`,
});

paginas['/404.html'] = pagina({
  caminho: '/404.html', titulo: 'Página não encontrada', descricao: 'Página não encontrada.', semIndex: true,
  corpo: `<section class="cab"><div class="sec-in"><h1>Página não encontrada</h1><p>O endereço pode ter mudado.</p><div class="acoes"><a class="btn" href="/">Ir para o início</a><a class="btn claro" href="/app/">Área do aluno</a></div></div></section>`,
});

// Landing page de fisioterapia pélvica (anúncios). Textos no bloco "fisioPelvica" do conteudo.json.
const lpPelvica = gerarFisioPelvica({ C, URL_SITE, ANO, esc, txt, campo, limpo, zapIcone: ico.zap, enderecoLinha });
if (lpPelvica) paginas[lpPelvica.caminho] = lpPelvica.html;
const foraDoSitemap = new Set(lpPelvica?.noindex ? [lpPelvica.caminho] : []);

// ---------------------------------------------------------------- escrever
rmSync(SAIDA, { recursive: true, force: true });
mkdirSync(SAIDA, { recursive: true });
for (const [caminho, html] of Object.entries(paginas)) {
  const arquivo = caminho.endsWith('.html') ? join(SAIDA, caminho) : join(SAIDA, caminho, 'index.html');
  mkdirSync(dirname(arquivo), { recursive: true });
  writeFileSync(arquivo, html);
}
cpSync(join(RAIZ, 'site', 'assets'), join(SAIDA, 'assets'), { recursive: true });
cpSync(join(RAIZ, 'app'), join(SAIDA, 'app'), { recursive: true });
writeFileSync(join(SAIDA, 'favicon.ico'), readFileSync(join(RAIZ, 'site', 'assets', 'img', 'favicon.png')));

const urls = Object.keys(paginas).filter((u) => !u.endsWith('.html') && !foraDoSitemap.has(u));
writeFileSync(join(SAIDA, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${URL_SITE}${u}</loc><priority>${u === '/' ? '1.0' : u.split('/').length > 3 ? '0.6' : '0.8'}</priority></url>`).join('\n')}
</urlset>
`);
writeFileSync(join(SAIDA, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /app/\n\nSitemap: ${URL_SITE}/sitemap.xml\n`);
if (C.adsenseClient) writeFileSync(join(SAIDA, 'ads.txt'), `google.com, ${C.adsenseClient.replace(/^ca-/, '')}, DIRECT, f08c47fec0942fa0\n`);

// Desliga o service worker antigo, da época em que o app ficava na raiz do site.
writeFileSync(join(SAIDA, 'sw.js'), `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (!k.startsWith('due-app-')) await caches.delete(k);
  await self.registration.unregister();
  for (const c of await self.clients.matchAll({ type: 'window' })) c.navigate(c.url);
})()));
`);

writeFileSync(join(SAIDA, '_headers'), `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
/sw.js
  Cache-Control: no-cache
/app/*
  Cache-Control: no-cache
/assets/*
  Cache-Control: public, max-age=86400
`);

const pendentes = new Set(Object.values(paginas).join('').match(/\[(PREENCHER|CONFIRMAR)[^\]]*\]/g) || []);
console.log(`Site gerado em publicar/ (${Object.keys(paginas).length} páginas). Itens ainda marcados para preencher/confirmar: ${pendentes.size}.`);
if (lpPelvica && !lpPelvica.temZap) console.log(`ATENÇÃO: ${lpPelvica.caminho} está sem número de WhatsApp (preencha "whatsapp" no conteudo.json); o botão leva para /contato/.`);
if (!existsSync(join(RAIZ, 'app', 'config.js')) || readFileSync(join(RAIZ, 'app', 'config.js'), 'utf8').includes('"COLE_AQUI"')) {
  console.log('ATENÇÃO: app/config.js ainda está sem a configuração do Firebase.');
  // No deploy automático (Cloudflare Workers Builds), para aqui: assim um config.js vazio nunca vai pro ar.
  if (process.env.WORKERS_CI || process.env.CI) process.exit(1);
}
