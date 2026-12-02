// Espaço Due — PWA (HTML + JS puro, sem etapa de build)
const FB = 'https://www.gstatic.com/firebasejs/13.4.0';
const { initializeApp } = await import(`${FB}/firebase-app.js`);
const {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  GoogleAuthProvider, signInWithPopup, signOut, updateProfile, sendPasswordResetEmail, connectAuthEmulator,
} = await import(`${FB}/firebase-auth.js`);
const {
  getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc,
  collection, query, where, orderBy, limit, getDocs, onSnapshot, runTransaction, serverTimestamp, writeBatch, deleteField,
} = await import(`${FB}/firebase-firestore.js`);

const CFG = self.APP_CONFIG || {};
const app$ = document.getElementById('app');

// ------------------------------------------------------------------ utils
const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const DIAS_LONGOS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const PAPEIS = { aluno: 'Aluno(a)', professor: 'Professor(a)', admin: 'Administração' };
const STATUS = { aberta: 'Inscrições abertas', fechada: 'Fechada p/ novos', encerrada: 'Encerrada' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = (n) => (n || '?').trim().split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase();
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ------------------------------------------------------- foto de perfil
// A foto é reduzida no próprio aparelho para 160×160 px (WebP, ou JPEG onde não houver WebP)
// e guardada como texto no documento users/{uid}: ~10 KB por pessoa, sem precisar do Storage
// (que exige o plano pago do Firebase). Mil alunos ocupam uns 10 MB do 1 GB gratuito.
const FOTO_LADO = 160;
const FOTO_MAX = 40000; // caracteres; o mesmo limite está em firestore.rules
const fotoOk = (f) => typeof f === 'string' && /^data:image\/(webp|jpeg);base64,/.test(f);

function avatarHTML(nome, foto, estilo = '') {
  const st = estilo ? ` style="${estilo}"` : '';
  return fotoOk(foto)
    ? `<span class="avatar"${st}><img src="${esc(foto)}" alt="" loading="lazy" decoding="async"></span>`
    : `<span class="avatar"${st}>${esc(initials(nome))}</span>`;
}

async function abrirImagem(file) {
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* navegador antigo: usa <img> */ }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch {
    throw new Error('Não consegui abrir essa imagem. Tente uma foto em JPG ou PNG.');
  } finally { URL.revokeObjectURL(url); }
}

async function comprimirFoto(file) {
  if (!file?.type?.startsWith('image/')) throw new Error('Escolha um arquivo de imagem.');
  let fonte = await abrirImagem(file);
  const w = fonte.width, h = fonte.height;
  if (!w || !h) throw new Error('Não consegui abrir essa imagem.');
  // Recorte quadrado no centro.
  let lado = Math.min(w, h), sx = (w - lado) / 2, sy = (h - lado) / 2;
  // Fotos grandes descem em etapas, para não ficarem serrilhadas.
  while (lado > FOTO_LADO * 3) {
    const meio = Math.round(lado / 2);
    const c = document.createElement('canvas');
    c.width = c.height = meio;
    const cx = c.getContext('2d');
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(fonte, sx, sy, lado, lado, 0, 0, meio, meio);
    fonte.close?.();
    fonte = c; lado = meio; sx = 0; sy = 0;
  }
  const c = document.createElement('canvas');
  c.width = c.height = FOTO_LADO;
  const cx = c.getContext('2d');
  cx.imageSmoothingQuality = 'high';
  cx.fillStyle = '#fff'; // PNG com transparência vira fundo branco no JPEG
  cx.fillRect(0, 0, FOTO_LADO, FOTO_LADO);
  cx.drawImage(fonte, sx, sy, lado, lado, 0, 0, FOTO_LADO, FOTO_LADO);
  fonte.close?.();
  for (const q of [0.82, 0.7, 0.55, 0.4]) {
    let url = c.toDataURL('image/webp', q);
    if (!url.startsWith('data:image/webp')) url = c.toDataURL('image/jpeg', q);
    if (url.length <= FOTO_MAX) return url;
  }
  throw new Error('A foto ficou grande demais. Tente outra.');
}

// Fotos de outras pessoas (listas de alunos da turma). Guardadas na memória enquanto o app
// está aberto, para não repetir leituras no Firestore a cada tela.
const fotosCache = new Map();
async function fotosDe(uids) {
  const faltam = [...new Set(uids)].filter((u) => u && !fotosCache.has(u));
  await Promise.all(faltam.map(async (u) => {
    try {
      const s = await getDoc(doc(db, 'users', u));
      fotosCache.set(u, s.exists() ? s.data().foto || '' : '');
    } catch { /* sem permissão ou offline: fica com as iniciais */ }
  }));
  return Object.fromEntries(uids.map((u) => [u, fotosCache.get(u) || '']));
}

// ------------------------------------------------- dados pessoais (LGPD)
const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];
const soDigitos = (s) => String(s ?? '').replace(/\D/g, '');

// CPF com os dois dígitos verificadores conferidos.
function cpfValido(v) {
  const c = soDigitos(v);
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  const dv = (n) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += Number(c[i]) * (n + 1 - i);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dv(9) === Number(c[9]) && dv(10) === Number(c[10]);
}

const mascara = {
  cpf: (v) => soDigitos(v).slice(0, 11)
    .replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2'),
  cep: (v) => soDigitos(v).slice(0, 8).replace(/(\d{5})(\d)/, '$1-$2'),
  tel: (v) => {
    const d = soDigitos(v).slice(0, 11);
    if (d.length <= 2) return d ? `(${d}` : '';
    const meio = d.length > 10 ? 5 : 4;
    return `(${d.slice(0, 2)}) ${d.slice(2, 2 + meio)}${d.length > 2 + meio ? '-' + d.slice(2 + meio) : ''}`;
  },
};
function aplicarMascara(input, tipo) {
  input.value = mascara[tipo](input.value);
  input.addEventListener('input', () => { input.value = mascara[tipo](input.value); });
}

const hojeISO = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
function idade(iso) {
  const [a, m, d] = iso.split('-').map(Number);
  const h = new Date();
  return h.getFullYear() - a - ((h.getMonth() + 1 < m || (h.getMonth() + 1 === m && h.getDate() < d)) ? 1 : 0);
}
function nascimentoTexto(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || '')) return '';
  const [a, m, d] = iso.split('-');
  return `${d}/${m}/${a} (${idade(iso)} anos)`;
}

// Consulta opcional ao ViaCEP; devolve null se não achar ou se a internet falhar.
async function buscarCep(cep) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 6000);
  try {
    const r = await fetch(`https://viacep.com.br/ws/${cep}/json/`, { signal: ctrl.signal });
    const j = r.ok ? await r.json() : null;
    return j && !j.erro ? j : null;
  } catch { return null; } finally { clearTimeout(t); }
}

const privadoRef = (uid) => doc(db, 'users', uid, 'privado', 'dados');

let toastTimer;
function toast(msg, isError = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), 3200);
}

function errMsg(e) {
  const code = e?.code || '';
  const map = {
    'auth/invalid-credential': 'E-mail ou senha incorretos.',
    'auth/invalid-email': 'E-mail inválido.',
    'auth/user-not-found': 'Não encontramos esse e-mail.',
    'auth/wrong-password': 'Senha incorreta.',
    'auth/email-already-in-use': 'Esse e-mail já tem cadastro. Use "Entrar".',
    'auth/weak-password': 'A senha precisa ter pelo menos 6 caracteres.',
    'auth/popup-closed-by-user': 'Login cancelado.',
    'auth/too-many-requests': 'Muitas tentativas. Tente de novo em alguns minutos.',
    'permission-denied': 'Você não tem permissão para isso.',
    unavailable: 'Sem conexão. Verifique a internet.',
  };
  return map[code] || e?.message || 'Algo deu errado.';
}

const icon = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>',
  turmas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>',
  mural: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16v12H8l-4 4z"/><path d="M8 9h8M8 12h5"/></svg>',
  perfil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>',
  users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c1-3.5 3.5-5 6.5-5s5.5 1.5 6.5 5"/><circle cx="17" cy="9" r="2.5"/><path d="M17 14c2.3 0 4 1.3 4.6 4"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>',
  cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>',
};

// ---------------------------------------------------------- horários
function diasTexto(dias = []) {
  return [...dias].sort().map((d) => DIAS[d]).join(', ') || '—';
}
/** Próxima ocorrência (Date) de uma turma a partir de agora, no fuso do aparelho. */
function proximaAula(t, from = new Date()) {
  if (!t?.dias?.length || !t.horario) return null;
  const [hh, mm] = t.horario.split(':').map(Number);
  const dur = Number(t.duracaoMin) || 50;
  for (let i = 0; i < 8; i++) {
    const d = new Date(from);
    d.setDate(d.getDate() + i);
    d.setHours(hh, mm, 0, 0);
    if (t.dias.includes(d.getDay()) && d.getTime() + dur * 60000 > from.getTime()) return d;
  }
  return null;
}
function quandoTexto(d) {
  if (!d) return '';
  const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
  const alvo = new Date(d); alvo.setHours(0, 0, 0, 0);
  const diff = Math.round((alvo - hoje) / 86400000);
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  if (diff === 0) return `Hoje, ${hora}`;
  if (diff === 1) return `Amanhã, ${hora}`;
  return `${DIAS_LONGOS[d.getDay()]}, ${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${hora}`;
}
function dataTexto(ts) {
  const d = ts?.toDate ? ts.toDate() : null;
  if (!d) return 'agora';
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }) + ' · ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

// ------------------------------------------------- checagem de config
const configOk = CFG.firebase?.apiKey && !String(CFG.firebase.apiKey).startsWith('COLE');
if (!configOk) {
  app$.innerHTML = `
    <div class="login">
      <img class="logo" src="/app/img/logo-dark.png" alt="Espaço Due">
      <div class="setup-warning">
        <b>Falta configurar o Firebase.</b><br>
        Abra o arquivo <code>config.js</code> e cole a configuração do seu projeto Firebase.
        O passo a passo está no <code>LEIA-ME.md</code>.
      </div>
    </div>`;
  throw new Error('config.js não configurado');
}

// ------------------------------------------------------------ firebase
const fbApp = initializeApp(CFG.firebase);
const auth = getAuth(fbApp);
const db = getFirestore(fbApp);
if (CFG.useEmulators && ['localhost', '127.0.0.1'].includes(location.hostname)) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}

// Service worker (cache offline + notificações em segundo plano)
let swReg = null;
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' }).then((r) => (swReg = r)).catch((e) => console.warn('SW', e));
}

// Prompt de instalação (Android/Chrome)
let installEvt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

// ---------------------------------------------------------------- estado
const S = { user: null, perfil: null, unsubs: [] };
let nomePendente = ''; // nome digitado no cadastro, usado ao criar o perfil
const isAdmin = () => S.perfil?.role === 'admin';
const isProf = () => S.perfil?.role === 'professor';
const isStaff = () => isAdmin() || isProf();

function limparListeners() { S.unsubs.forEach((u) => u()); S.unsubs = []; }

// ------------------------------------------------------------------ auth
onAuthStateChanged(auth, async (user) => {
  limparListeners();
  S.user = user;
  if (!user) { S.perfil = null; return renderLogin(); }
  try {
    const ref = doc(db, 'users', user.uid);
    let snap = await getDoc(ref);
    if (!snap.exists()) {
      const novo = {
        nome: nomePendente || user.displayName || (user.email || '').split('@')[0],
        email: user.email || '',
        role: 'aluno',
        criadoEm: serverTimestamp(),
      };
      await setDoc(ref, novo);
      snap = await getDoc(ref);
    }
    S.perfil = { id: user.uid, ...snap.data() };
    if (!location.hash || location.hash === '#/') location.hash = '#/inicio';
    route();
    escutarPushEmPrimeiroPlano();
  } catch (e) {
    console.error(e);
    toast(errMsg(e), true);
  }
});

function renderLogin(modo = 'entrar') {
  app$.innerHTML = `
    <div class="login">
      <img class="logo" src="/app/img/logo-dark.png" alt="Espaço Due">
      <form class="panel" id="loginForm" novalidate>
        <div class="tabs">
          <button type="button" data-m="entrar" class="${modo === 'entrar' ? 'on' : ''}">Entrar</button>
          <button type="button" data-m="criar" class="${modo === 'criar' ? 'on' : ''}">Criar conta</button>
        </div>
        ${modo === 'criar' ? `<div><label for="nome">Seu nome</label><input id="nome" autocomplete="name" required placeholder="Como quer ser chamado(a)"></div>` : ''}
        <div><label for="email">E-mail</label><input id="email" type="email" autocomplete="email" required placeholder="voce@email.com"></div>
        <div><label for="senha">Senha</label><input id="senha" type="password" autocomplete="${modo === 'criar' ? 'new-password' : 'current-password'}" required minlength="6" placeholder="mínimo 6 caracteres"></div>
        <button class="btn block" type="submit">${modo === 'criar' ? 'Criar minha conta' : 'Entrar'}</button>
        ${modo === 'entrar' ? '<button type="button" class="link small" id="esqueci">Esqueci minha senha</button>' : ''}
        <div class="divider">ou</div>
        <button type="button" class="btn light block" id="google">
          <svg width="18" height="18" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
          Continuar com Google
        </button>
      </form>
      <p class="small" style="color:#8b9595;text-align:center;max-width:340px">Professores e administração usam o mesmo login. O acesso de cada um é liberado pelo estúdio.<br><br><a href="/" style="color:var(--teal)">‹ Voltar para o site do Espaço Due</a></p>
    </div>`;

  $$('.tabs button').forEach((b) => b.addEventListener('click', () => renderLogin(b.dataset.m)));
  $('#google').addEventListener('click', async () => {
    try { await signInWithPopup(auth, new GoogleAuthProvider()); } catch (e) { toast(errMsg(e), true); }
  });
  $('#esqueci')?.addEventListener('click', async () => {
    const email = $('#email').value.trim();
    if (!email) return toast('Digite seu e-mail acima primeiro.', true);
    try { await sendPasswordResetEmail(auth, email); toast('Enviamos um link para redefinir a senha.'); } catch (e) { toast(errMsg(e), true); }
  });
  $('#loginForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = ev.submitter || $('#loginForm .btn');
    btn.disabled = true;
    const email = $('#email').value.trim();
    const senha = $('#senha').value;
    try {
      if (modo === 'criar') {
        const nome = $('#nome').value.trim();
        if (!nome) throw new Error('Informe seu nome.');
        nomePendente = nome;
        const cred = await createUserWithEmailAndPassword(auth, email, senha);
        updateProfile(cred.user, { displayName: nome }).catch(() => {});
      } else {
        await signInWithEmailAndPassword(auth, email, senha);
      }
    } catch (e) {
      toast(errMsg(e), true);
      btn.disabled = false;
    }
  });
}

// ---------------------------------------------------------------- shell
function shell(rota, conteudo) {
  const nav = [
    ['inicio', 'Início', icon.home],
    ['turmas', 'Turmas', icon.turmas],
    ['mural', 'Mural', icon.mural],
    ...(isAdmin() ? [['usuarios', 'Pessoas', icon.users]] : []),
    ['perfil', 'Perfil', icon.perfil],
  ];
  app$.innerHTML = `
    <header class="topbar">
      <a href="#/inicio"><img src="/app/img/logo-dark.png" alt="Espaço Due"></a>
      <a class="me" href="#/perfil"><div class="who"><b>${esc(S.perfil.nome)}</b><br>${esc(PAPEIS[S.perfil.role] || '')}</div>${avatarHTML(S.perfil.nome, S.perfil.foto)}</a>
    </header>
    <main id="main">${conteudo}</main>
    <nav class="nav">
      ${nav.map(([k, l, i]) => `<a href="#/${k}" class="${rota === k ? 'on' : ''}">${i}<span>${l}</span></a>`).join('')}
    </nav>`;
  scrollTo(0, 0);
  return $('#main');
}

const routes = [
  [/^#\/inicio$/, viewInicio],
  [/^#\/turmas$/, viewTurmas],
  [/^#\/turmas\/encerradas$/, (m) => viewTurmas(m, true)],
  [/^#\/turma\/nova$/, viewTurmaForm],
  [/^#\/turma\/([\w-]+)\/editar$/, viewTurmaForm],
  [/^#\/turma\/([\w-]+)$/, viewTurma],
  [/^#\/mural$/, viewMural],
  [/^#\/perfil$/, viewPerfil],
  [/^#\/usuarios$/, viewUsuarios],
];

function route() {
  if (!S.perfil) return;
  limparListeners();
  const h = location.hash || '#/inicio';
  for (const [re, fn] of routes) {
    const m = h.match(re);
    if (m) {
      Promise.resolve(fn(m)).catch((e) => { console.error(e); toast(errMsg(e), true); });
      return;
    }
  }
  location.hash = '#/inicio';
}
addEventListener('hashchange', route);

// ------------------------------------------------------------ dados
async function carregarTurmas({ incluirEncerradas = false } = {}) {
  const q = incluirEncerradas
    ? query(collection(db, 'turmas'))
    : query(collection(db, 'turmas'), where('status', 'in', ['aberta', 'fechada']));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.nome || '').localeCompare(b.nome || '', 'pt-BR'));
}
async function minhasInscricoes() {
  const snap = await getDocs(query(collection(db, 'inscricoes'), where('uid', '==', S.user.uid)));
  return new Set(snap.docs.map((d) => d.data().turmaId));
}

function spotsHTML(t) {
  const cap = Number(t.capacidade) || 0;
  const ins = Number(t.inscritos) || 0;
  const vagas = Math.max(0, cap - ins);
  const pct = cap ? Math.min(100, Math.round((ins / cap) * 100)) : 0;
  return `<div class="spots">
    <div class="bar"><i class="${vagas === 0 ? 'full' : ''}" style="width:${pct}%"></i></div>
    <div class="txt"><span>${ins} de ${cap} alunos</span><span>${vagas === 0 ? 'Sem vagas' : `${vagas} vaga${vagas > 1 ? 's' : ''}`}</span></div>
  </div>`;
}
function statusBadge(t) {
  const lotada = t.status === 'aberta' && (t.inscritos || 0) >= (t.capacidade || 0);
  if (lotada) return '<span class="badge lotada">Lotada</span>';
  return `<span class="badge ${t.status}">${STATUS[t.status] || t.status}</span>`;
}
function turmaMeta(t) {
  return `<div class="meta">
    <span>${icon.cal}${esc(diasTexto(t.dias))}</span>
    <span>${icon.clock}${esc(t.horario || '--:--')} · ${esc(t.duracaoMin || 50)} min</span>
    ${t.professorNome ? `<span>${icon.user}${esc(t.professorNome)}</span>` : ''}
  </div>`;
}

async function inscrever(turmaId) {
  const tRef = doc(db, 'turmas', turmaId);
  const iRef = doc(db, 'inscricoes', `${turmaId}_${S.user.uid}`);
  await runTransaction(db, async (tx) => {
    const t = await tx.get(tRef);
    const i = await tx.get(iRef);
    if (!t.exists()) throw new Error('Turma não encontrada.');
    if (i.exists()) throw new Error('Você já está nesta turma.');
    const d = t.data();
    if (d.status !== 'aberta') throw new Error('Esta turma não está aceitando novos alunos.');
    if ((d.inscritos || 0) >= d.capacidade) throw new Error('Turma lotada.');
    tx.update(tRef, { inscritos: (d.inscritos || 0) + 1 });
    tx.set(iRef, { turmaId, uid: S.user.uid, nome: S.perfil.nome, email: S.perfil.email || '', criadoEm: serverTimestamp() });
  });
}
async function desinscrever(turmaId, uid = S.user.uid) {
  const tRef = doc(db, 'turmas', turmaId);
  const iRef = doc(db, 'inscricoes', `${turmaId}_${uid}`);
  await runTransaction(db, async (tx) => {
    const t = await tx.get(tRef);
    const i = await tx.get(iRef);
    if (!i.exists()) return;
    tx.update(tRef, { inscritos: Math.max(0, (t.data().inscritos || 0) - 1) });
    tx.delete(iRef);
  });
}

// ---------------------------------------------------------------- início
async function viewInicio() {
  const main = shell('inicio', '<div class="empty">Carregando…</div>');
  const [turmas, minhas, noticias] = await Promise.all([
    carregarTurmas(),
    isStaff() ? Promise.resolve(new Set()) : minhasInscricoes(),
    getDocs(query(collection(db, 'noticias'), orderBy('criadoEm', 'desc'), limit(3))),
  ]);
  let minhasTurmas;
  if (isAdmin()) minhasTurmas = turmas;
  else if (isProf()) minhasTurmas = turmas.filter((t) => t.professorId === S.user.uid);
  else minhasTurmas = turmas.filter((t) => minhas.has(t.id));

  const proximas = minhasTurmas
    .map((t) => ({ t, d: proximaAula(t) }))
    .filter((x) => x.d)
    .sort((a, b) => a.d - b.d)
    .slice(0, isAdmin() ? 6 : 4);

  const primeiroNome = (S.perfil.nome || '').split(' ')[0];
  const tituloProx = isAdmin() ? 'Próximas aulas do estúdio' : isProf() ? 'Suas próximas aulas' : 'Suas próximas aulas';

  main.innerHTML = `
    <section class="card hero">
      <h1 style="font-size:1.4rem">Olá, ${esc(primeiroNome)}!</h1>
      <p class="muted">${proximas[0] ? `Sua próxima aula: <b style="color:#fff">${esc(proximas[0].t.nome)}</b>, ${esc(quandoTexto(proximas[0].d).toLowerCase())}.` : isStaff() ? 'Bem-vindo(a) ao painel do Espaço Due.' : 'Escolha uma turma para começar.'}</p>
    </section>

    ${avisoNotificacoesHTML()}

    <section class="list">
      <div class="page-head"><h2>${tituloProx}</h2><a href="#/turmas" class="small">Ver turmas</a></div>
      ${proximas.length ? proximas.map(({ t, d }) => `
        <a class="card" href="#/turma/${t.id}">
          <div class="next-class">
            <div class="when"><small>${DIAS[d.getDay()]}</small><b>${esc(t.horario)}</b></div>
            <div><h3>${esc(t.nome)}</h3><p class="muted small">${esc(quandoTexto(d))}${t.professorNome ? ` · ${esc(t.professorNome)}` : ''}</p></div>
          </div>
        </a>`).join('') : `<div class="card empty">${isStaff() ? 'Nenhuma aula agendada.' : 'Você ainda não está em nenhuma turma.'}<br><br><a class="btn sm" href="#/turmas">${isStaff() ? 'Ver turmas' : 'Escolher turma'}</a></div>`}
    </section>

    <section class="list">
      <div class="page-head"><h2>Mural</h2><a href="#/mural" class="small">Ver tudo</a></div>
      ${noticias.docs.length ? noticias.docs.map((n) => noticiaHTML({ id: n.id, ...n.data() }, false)).join('') : '<div class="card empty">Nenhuma notícia ainda.</div>'}
    </section>`;
  ligarAvisoNotificacoes(main);
}

// ------------------------------------------------------- notificações
function pushSuportado() {
  return 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
}
function avisoNotificacoesHTML() {
  const ativo = localStorage.getItem('due.pushToken') && 'Notification' in window && Notification.permission === 'granted';
  if (ativo) return '';
  if (isIOS && !isStandalone) {
    return `<section class="card aqua">
      <h3>Receba lembretes no iPhone</h3>
      <p class="small">No iPhone, as notificações só funcionam com o app instalado na tela de início:</p>
      <ol class="steps small"><li>Toque em <b>Compartilhar</b> (o quadrado com a seta) no Safari.</li><li>Escolha <b>Adicionar à Tela de Início</b>.</li><li>Abra o Espaço Due pelo ícone e ative as notificações.</li></ol>
    </section>`;
  }
  if (!pushSuportado()) return '';
  if (Notification.permission === 'denied') {
    return `<section class="card aqua"><h3>Notificações bloqueadas</h3><p class="small">Libere as notificações deste site nas configurações do navegador para receber lembretes das aulas e novidades.</p></section>`;
  }
  return `<section class="card aqua">
    <h3>Ative as notificações</h3>
    <p class="small">Receba um lembrete antes de cada aula e as novidades do estúdio.</p>
    <div class="btn-row"><button class="btn sm" data-ativar-push>Ativar notificações</button>
    ${installEvt ? '<button class="btn sm ghost" data-instalar>Instalar app</button>' : ''}</div>
  </section>`;
}
function ligarAvisoNotificacoes(root) {
  $('[data-ativar-push]', root)?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    const ok = await ativarNotificacoes();
    if (ok) e.target.closest('section').remove(); else e.target.disabled = false;
  });
  $('[data-instalar]', root)?.addEventListener('click', instalarApp);
}
async function instalarApp() {
  if (!installEvt) return toast('Use o menu do navegador: "Instalar app" ou "Adicionar à tela inicial".');
  installEvt.prompt();
  await installEvt.userChoice;
  installEvt = null;
}

async function ativarNotificacoes() {
  try {
    if (isIOS && !isStandalone) { toast('Instale o app na tela de início primeiro (Compartilhar > Adicionar à Tela de Início).', true); return false; }
    if (!pushSuportado()) { toast('Este navegador não suporta notificações.', true); return false; }
    if (!CFG.vapidKey || CFG.vapidKey.startsWith('COLE')) { toast('Falta a chave VAPID no config.js.', true); return false; }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast('Você não permitiu as notificações.', true); return false; }
    const { getMessaging, getToken, isSupported } = await import(`${FB}/firebase-messaging.js`);
    if (!(await isSupported())) { toast('Notificações não suportadas neste navegador.', true); return false; }
    const reg = swReg || (await navigator.serviceWorker.ready);
    const token = await getToken(getMessaging(fbApp), { vapidKey: CFG.vapidKey, serviceWorkerRegistration: reg });
    if (!token) throw new Error('Não foi possível gerar o token de notificação.');
    await setDoc(doc(db, 'tokens', token), {
      uid: S.user.uid,
      plataforma: isIOS ? 'ios' : /android/i.test(navigator.userAgent) ? 'android' : 'web',
      atualizadoEm: serverTimestamp(),
    });
    localStorage.setItem('due.pushToken', token);
    toast('Notificações ativadas!');
    escutarPushEmPrimeiroPlano();
    return true;
  } catch (e) {
    console.error(e);
    toast(errMsg(e), true);
    return false;
  }
}
async function desativarNotificacoes() {
  const token = localStorage.getItem('due.pushToken');
  try {
    if (token) await deleteDoc(doc(db, 'tokens', token));
    const { getMessaging, deleteToken } = await import(`${FB}/firebase-messaging.js`);
    await deleteToken(getMessaging(fbApp)).catch(() => {});
  } catch (e) { console.warn(e); }
  localStorage.removeItem('due.pushToken');
}
let escutandoPush = false;
async function escutarPushEmPrimeiroPlano() {
  if (escutandoPush || !localStorage.getItem('due.pushToken') || !pushSuportado()) return;
  try {
    const { getMessaging, onMessage, isSupported } = await import(`${FB}/firebase-messaging.js`);
    if (!(await isSupported())) return;
    escutandoPush = true;
    onMessage(getMessaging(fbApp), (p) => {
      const n = p.notification || p.data || {};
      toast(`${n.title || 'Espaço Due'}: ${n.body || ''}`);
    });
  } catch (e) { console.warn(e); }
}

// ---------------------------------------------------------------- turmas
async function viewTurmas(_m, encerradas = false) {
  const main = shell('turmas', '<div class="empty">Carregando…</div>');
  const [todas, minhas] = await Promise.all([
    carregarTurmas({ incluirEncerradas: isAdmin() && encerradas }),
    isStaff() ? Promise.resolve(new Set()) : minhasInscricoes(),
  ]);
  const turmas = encerradas ? todas.filter((t) => t.status === 'encerrada') : todas.filter((t) => t.status !== 'encerrada');

  let intro = '';
  if (!isStaff()) intro = '<p class="muted">Escolha uma turma com vagas e toque em <b>Inscrever-se</b>.</p>';

  const cards = turmas.map((t) => {
    const inscrito = minhas.has(t.id);
    const minhaTurma = isProf() && t.professorId === S.user.uid;
    const podeInscrever = t.status === 'aberta' && (t.inscritos || 0) < t.capacidade;
    let acao = '';
    if (!isStaff()) {
      if (inscrito) acao = `<div class="btn-row"><span class="badge dark">Você está nesta turma</span></div>`;
      else if (podeInscrever) acao = `<button class="btn sm" data-inscrever="${t.id}">Inscrever-se</button>`;
    }
    return `<div class="card">
      <a href="#/turma/${t.id}" style="text-decoration:none;color:inherit;display:flex;flex-direction:column;gap:10px">
        <div class="card-head"><h3>${esc(t.nome)}</h3>${minhaTurma ? '<span class="badge dark">Sua turma</span>' : statusBadge(t)}</div>
        ${turmaMeta(t)}
        ${spotsHTML(t)}
      </a>
      ${acao}
    </div>`;
  }).join('');

  main.innerHTML = `
    <div class="page-head"><h1>Turmas</h1>${isAdmin() ? '<a class="btn sm" href="#/turma/nova">+ Nova turma</a>' : ''}</div>
    ${isAdmin() ? `<div class="seg"><a href="#/turmas" class="${encerradas ? '' : 'on'}">Ativas</a><a href="#/turmas/encerradas" class="${encerradas ? 'on' : ''}">Encerradas</a></div>` : ''}
    ${intro}
    <div class="list">${cards || `<div class="card empty">${encerradas ? 'Nenhuma turma encerrada.' : isAdmin() ? 'Nenhuma turma ainda. Crie a primeira!' : 'Nenhuma turma disponível no momento.'}</div>`}</div>`;

  $$('[data-inscrever]', main).forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try { await inscrever(b.dataset.inscrever); toast('Inscrição feita! Até a aula 🙂'); route(); } catch (e) { toast(errMsg(e), true); b.disabled = false; }
  }));
}

async function viewTurma(m) {
  const id = m[1];
  const main = shell('turmas', '<div class="empty">Carregando…</div>');
  const snap = await getDoc(doc(db, 'turmas', id));
  if (!snap.exists()) { main.innerHTML = '<div class="card empty">Turma não encontrada.</div>'; return; }
  const t = { id, ...snap.data() };
  const podeVerAlunos = isAdmin() || (isProf() && t.professorId === S.user.uid);

  let alunos = [];
  if (podeVerAlunos) {
    const s = await getDocs(query(collection(db, 'inscricoes'), where('turmaId', '==', id)));
    alunos = s.docs.map((d) => d.data()).sort((a, b) => (a.nome || '').localeCompare(b.nome || '', 'pt-BR'));
    const fotos = await fotosDe(alunos.map((a) => a.uid));
    alunos.forEach((a) => { a.foto = fotos[a.uid]; });
  }
  let inscrito = false;
  if (!isStaff()) inscrito = (await getDoc(doc(db, 'inscricoes', `${id}_${S.user.uid}`))).exists();
  const prox = t.status !== 'encerrada' ? proximaAula(t) : null;

  let acoesAluno = '';
  if (!isStaff()) {
    if (inscrito) acoesAluno = `<button class="btn danger block" id="sair">Sair desta turma</button>`;
    else if (t.status === 'aberta' && (t.inscritos || 0) < t.capacidade) acoesAluno = `<button class="btn block" id="entrar">Inscrever-se nesta turma</button>`;
    else acoesAluno = `<p class="muted small" style="text-align:center">${t.status === 'aberta' ? 'Turma lotada no momento.' : 'Esta turma não está aceitando novos alunos.'}</p>`;
  }

  let acoesAdmin = '';
  if (isAdmin()) {
    const b = [];
    b.push(`<a class="btn sm ghost" href="#/turma/${id}/editar">Editar</a>`);
    if (t.status === 'aberta') b.push('<button class="btn sm dark" data-status="fechada">Fechar p/ novos alunos</button>');
    if (t.status === 'fechada' || t.status === 'encerrada') b.push('<button class="btn sm" data-status="aberta">Reabrir inscrições</button>');
    if (t.status !== 'encerrada') b.push('<button class="btn sm danger" data-status="encerrada">Encerrar turma</button>');
    else b.push('<button class="btn sm danger" id="excluir">Excluir turma</button>');
    acoesAdmin = `<div class="card"><h3>Administração</h3><div class="btn-row">${b.join('')}</div>
      <p class="muted small">"Fechar" mantém os alunos atuais e só impede novas inscrições. "Encerrar" finaliza a turma e para os lembretes.</p></div>`;
  }

  main.innerHTML = `
    <button class="back" onclick="history.length > 1 ? history.back() : (location.hash='#/turmas')">‹ Voltar</button>
    <section class="card">
      <div class="card-head"><h1 style="font-size:1.35rem">${esc(t.nome)}</h1>${statusBadge(t)}</div>
      ${turmaMeta(t)}
      ${t.descricao ? `<p class="muted" style="white-space:pre-wrap">${esc(t.descricao)}</p>` : ''}
      ${spotsHTML(t)}
      ${prox ? `<p class="small"><b>Próxima aula:</b> ${esc(quandoTexto(prox))}</p>` : ''}
      ${inscrito ? `<p class="small muted">Você recebe um lembrete ${esc(CFG.lembreteMinutos || 60)} min antes de cada aula (com as notificações ativadas).</p>` : ''}
      ${acoesAluno}
    </section>
    ${acoesAdmin}
    ${podeVerAlunos ? `<section class="card">
      <div class="card-head"><h3>Alunos (${alunos.length})</h3></div>
      <div class="people">${alunos.length ? alunos.map((a) => `
        <div class="p"><div class="info">${avatarHTML(a.nome, a.foto)}<div><b>${esc(a.nome)}</b><small class="muted">${esc(a.email)}</small></div></div>
        ${isAdmin() ? `<button class="btn sm danger" data-remover="${esc(a.uid)}" data-nome="${esc(a.nome)}">Remover</button>` : ''}</div>`).join('') : '<p class="muted small">Nenhum aluno inscrito ainda.</p>'}</div>
    </section>` : ''}`;

  $('#entrar', main)?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await inscrever(id); toast('Inscrição feita! Até a aula 🙂'); route(); } catch (err) { toast(errMsg(err), true); e.target.disabled = false; }
  });
  $('#sair', main)?.addEventListener('click', async (e) => {
    if (!confirm(`Sair da turma ${t.nome}?`)) return;
    e.target.disabled = true;
    try { await desinscrever(id); toast('Você saiu da turma.'); route(); } catch (err) { toast(errMsg(err), true); e.target.disabled = false; }
  });
  $$('[data-status]', main).forEach((b) => b.addEventListener('click', async () => {
    const novo = b.dataset.status;
    if (novo === 'encerrada' && !confirm('Encerrar esta turma? Ela some da lista dos alunos e os lembretes param.')) return;
    try { await updateDoc(doc(db, 'turmas', id), { status: novo }); toast('Turma atualizada.'); route(); } catch (err) { toast(errMsg(err), true); }
  }));
  $$('[data-remover]', main).forEach((b) => b.addEventListener('click', async () => {
    if (!confirm(`Remover ${b.dataset.nome} desta turma?`)) return;
    try { await desinscrever(id, b.dataset.remover); toast('Aluno removido.'); route(); } catch (err) { toast(errMsg(err), true); }
  }));
  $('#excluir', main)?.addEventListener('click', async () => {
    if (!confirm('Excluir a turma definitivamente? Isso não pode ser desfeito.')) return;
    try {
      const s = await getDocs(query(collection(db, 'inscricoes'), where('turmaId', '==', id)));
      const batch = writeBatch(db);
      s.docs.forEach((d) => batch.delete(d.ref));
      batch.delete(doc(db, 'turmas', id));
      await batch.commit();
      toast('Turma excluída.');
      location.hash = '#/turmas/encerradas';
    } catch (err) { toast(errMsg(err), true); }
  });
}

async function viewTurmaForm(m) {
  if (!isAdmin()) { location.hash = '#/turmas'; return; }
  const id = m[1];
  const main = shell('turmas', '<div class="empty">Carregando…</div>');
  const [profsSnap, tSnap] = await Promise.all([
    getDocs(query(collection(db, 'users'), where('role', 'in', ['professor', 'admin']))),
    id ? getDoc(doc(db, 'turmas', id)) : Promise.resolve(null),
  ]);
  const t = tSnap?.exists() ? tSnap.data() : { nome: '', dias: [], horario: '07:00', duracaoMin: 50, capacidade: 6, descricao: '', professorId: '' };
  const profs = profsSnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.nome || '').localeCompare(b.nome || '', 'pt-BR'));

  main.innerHTML = `
    <button class="back" onclick="history.back()">‹ Voltar</button>
    <h1 style="font-size:1.4rem">${id ? 'Editar turma' : 'Nova turma'}</h1>
    <form class="card" id="f">
      <div class="field"><label for="nome">Nome da turma</label><input id="nome" required value="${esc(t.nome)}" placeholder="Ex.: Pilates Solo – manhã"></div>
      <div class="field"><label>Dias da semana</label><div class="days">
        ${[1, 2, 3, 4, 5, 6, 0].map((d) => `<label><input type="checkbox" name="dia" value="${d}" ${t.dias?.includes(d) ? 'checked' : ''}>${DIAS[d]}</label>`).join('')}
      </div></div>
      <div class="row field">
        <div><label for="horario">Horário</label><input id="horario" type="time" required value="${esc(t.horario)}"></div>
        <div><label for="dur">Duração (min)</label><input id="dur" type="number" min="15" max="240" step="5" required value="${esc(t.duracaoMin)}"></div>
      </div>
      <div class="row field">
        <div><label for="cap">Vagas (capacidade)</label><input id="cap" type="number" min="1" max="200" required value="${esc(t.capacidade)}"></div>
        <div><label for="prof">Professor(a)</label><select id="prof">
          <option value="">— a definir —</option>
          ${profs.map((p) => `<option value="${p.id}" ${p.id === t.professorId ? 'selected' : ''}>${esc(p.nome)}</option>`).join('')}
        </select></div>
      </div>
      <div class="field"><label for="desc">Descrição (opcional)</label><textarea id="desc" placeholder="Nível, local, o que levar…">${esc(t.descricao)}</textarea></div>
      ${!profs.length ? '<p class="muted small">Dica: para aparecer aqui, a pessoa precisa criar conta no app e você muda o papel dela para Professor(a) em <a href="#/usuarios">Pessoas</a>.</p>' : ''}
      <button class="btn block" type="submit">${id ? 'Salvar alterações' : 'Criar turma'}</button>
    </form>`;

  $('#f', main).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const dias = $$('input[name=dia]:checked', main).map((i) => Number(i.value));
    if (!dias.length) return toast('Escolha pelo menos um dia da semana.', true);
    const profId = $('#prof', main).value;
    const dados = {
      nome: $('#nome', main).value.trim(),
      dias,
      horario: $('#horario', main).value,
      duracaoMin: Number($('#dur', main).value),
      capacidade: Number($('#cap', main).value),
      descricao: $('#desc', main).value.trim(),
      professorId: profId,
      professorNome: profs.find((p) => p.id === profId)?.nome || '',
    };
    if (id && dados.capacidade < (t.inscritos || 0)) return toast(`A turma já tem ${t.inscritos} alunos. A capacidade não pode ser menor.`, true);
    try {
      if (id) {
        await updateDoc(doc(db, 'turmas', id), dados);
        toast('Turma atualizada.');
        location.hash = `#/turma/${id}`;
      } else {
        const ref = await addDoc(collection(db, 'turmas'), { ...dados, inscritos: 0, status: 'aberta', criadoEm: serverTimestamp() });
        toast('Turma criada!');
        location.hash = `#/turma/${ref.id}`;
      }
    } catch (e) { toast(errMsg(e), true); }
  });
}

// ---------------------------------------------------------------- mural
function noticiaHTML(n, comAcoes) {
  const podeApagar = comAcoes && (isAdmin() || n.autorId === S.user.uid);
  return `<article class="card news">
    <h3>${esc(n.titulo)}</h3>
    <p class="body">${esc(n.texto)}</p>
    <div class="foot"><span>${esc(n.autorNome || 'Espaço Due')} · ${esc(dataTexto(n.criadoEm))}</span>
    ${podeApagar ? `<button class="btn sm danger" data-apagar="${n.id}">Apagar</button>` : ''}</div>
  </article>`;
}

async function viewMural() {
  const main = shell('mural', '');
  main.innerHTML = `
    <div class="page-head"><h1>Mural</h1></div>
    ${isStaff() ? `<form class="card" id="nova">
      <h3>Publicar notícia</h3>
      <div class="field" style="margin:0"><input id="titulo" required maxlength="120" placeholder="Título"></div>
      <div class="field" style="margin:0"><textarea id="texto" required maxlength="4000" placeholder="Escreva o recado para os alunos…"></textarea></div>
      <label class="check"><input type="checkbox" id="push" checked> Enviar notificação para todos</label>
      <button class="btn" type="submit">Publicar</button>
    </form>` : ''}
    <div class="list" id="lista"><div class="empty">Carregando…</div></div>`;

  const lista = $('#lista', main);
  const unsub = onSnapshot(query(collection(db, 'noticias'), orderBy('criadoEm', 'desc'), limit(50)), (s) => {
    lista.innerHTML = s.docs.length ? s.docs.map((d) => noticiaHTML({ id: d.id, ...d.data() }, true)).join('') : '<div class="card empty">Nenhuma notícia ainda.</div>';
  }, (e) => toast(errMsg(e), true));
  S.unsubs.push(unsub);

  lista.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-apagar]');
    if (!b || !confirm('Apagar esta notícia?')) return;
    try { await deleteDoc(doc(db, 'noticias', b.dataset.apagar)); toast('Notícia apagada.'); } catch (err) { toast(errMsg(err), true); }
  });

  $('#nova', main)?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = $('#nova .btn', main);
    btn.disabled = true;
    const push = $('#push', main).checked;
    try {
      await addDoc(collection(db, 'noticias'), {
        titulo: $('#titulo', main).value.trim(),
        texto: $('#texto', main).value.trim(),
        autorId: S.user.uid,
        autorNome: S.perfil.nome,
        criadoEm: serverTimestamp(),
        pushStatus: push ? 'pendente' : 'nao',
      });
      ev.target.reset();
      toast(push ? 'Publicado! A notificação sai em alguns minutos.' : 'Publicado!');
    } catch (e) { toast(errMsg(e), true); }
    btn.disabled = false;
  });
}

// ---------------------------------------------------------------- perfil
async function viewPerfil() {
  const main = shell('perfil', '<div class="empty">Carregando…</div>');
  const pushOn = !!localStorage.getItem('due.pushToken') && 'Notification' in window && Notification.permission === 'granted';
  let priv = {};
  try {
    const ps = await getDoc(privadoRef(S.user.uid));
    if (ps.exists()) priv = ps.data();
  } catch (e) { console.warn('Dados pessoais indisponíveis', e); }
  if (!main.isConnected) return; // a pessoa já mudou de tela
  const end = priv.endereco || {};
  const campo = (id, rotulo, attrs = '', valor = '') =>
    `<div class="field" style="margin:0"><label for="${id}">${rotulo}</label><input id="${id}" value="${esc(valor)}" ${attrs}></div>`;
  main.innerHTML = `
    <div class="page-head"><h1>Perfil</h1></div>
    <form class="card" id="f" novalidate>
      <div class="info" style="display:flex;gap:14px;align-items:center">${avatarHTML(S.perfil.nome, S.perfil.foto, 'width:72px;height:72px;font-size:1.5rem')}
        <div><b>${esc(S.perfil.nome)}</b><br><span class="badge">${esc(PAPEIS[S.perfil.role] || S.perfil.role)}</span>
          <div class="btn-row" style="margin-top:8px">
            <label class="btn sm ghost" for="fotoIn" id="fotoBtn">${S.perfil.foto ? 'Trocar foto' : 'Adicionar foto'}</label>
            ${S.perfil.foto ? '<button type="button" class="btn sm danger" id="fotoDel">Remover</button>' : ''}
          </div>
          <input type="file" id="fotoIn" accept="image/*" hidden></div></div>
      <p class="small muted" style="margin:0">Sua foto aparece só para você, professores e administração. Ela é reduzida no celular antes de enviar.</p>
      <div class="field" style="margin:0"><label for="email">E-mail</label><input id="email" type="email" value="${esc(S.perfil.email || S.user.email || '')}" readonly disabled>
        <small class="muted">É o e-mail do seu login e não pode ser alterado aqui.</small></div>
      ${campo('nome', 'Nome', 'required maxlength="80" autocomplete="name"', S.perfil.nome)}
      ${campo('tel', 'Telefone / WhatsApp (opcional)', 'type="tel" inputmode="tel" autocomplete="tel" placeholder="(00) 00000-0000"', S.perfil.telefone || '')}

      <h3 style="margin-top:8px">Dados pessoais</h3>
      <p class="small muted" style="margin:0">Só você e a administração do estúdio veem estes dados. Usamos para o seu cadastro e contrato.</p>
      <div class="row">
        ${campo('cpf', 'CPF', 'inputmode="numeric" placeholder="000.000.000-00"', priv.cpf ? mascara.cpf(priv.cpf) : '')}
        ${campo('nasc', 'Data de nascimento', `type="date" min="1900-01-01" max="${hojeISO()}" autocomplete="bday"`, priv.nascimento || '')}
      </div>

      <h3 style="margin-top:8px">Endereço</h3>
      <div class="row">
        <div class="field" style="margin:0"><label for="cep">CEP</label><input id="cep" inputmode="numeric" autocomplete="postal-code" placeholder="00000-000" value="${esc(end.cep ? mascara.cep(end.cep) : '')}">
          <small class="muted" id="cepInfo"></small></div>
        <div class="field" style="margin:0"><label for="uf">UF</label><select id="uf"><option value="">—</option>${UFS.map((u) => `<option ${end.uf === u ? 'selected' : ''}>${u}</option>`).join('')}</select></div>
      </div>
      ${campo('rua', 'Rua', 'maxlength="120" autocomplete="address-line1"', end.rua || '')}
      <div class="row">
        ${campo('numero', 'Número', 'maxlength="20"', end.numero || '')}
        ${campo('compl', 'Complemento', 'maxlength="60" placeholder="Apto, bloco…" autocomplete="address-line2"', end.complemento || '')}
      </div>
      ${campo('bairro', 'Bairro', 'maxlength="80"', end.bairro || '')}
      ${campo('cidade', 'Cidade', 'maxlength="80" autocomplete="address-level2"', end.cidade || '')}
      <button class="btn" type="submit">Salvar</button>
    </form>

    <section class="card">
      <h3>Notificações</h3>
      <p class="small muted">${pushOn ? 'Ativadas neste aparelho. Você recebe lembretes das aulas e as novidades do mural.' : 'Desativadas neste aparelho.'}</p>
      ${isIOS && !isStandalone ? '<p class="small">No iPhone, instale o app na tela de início primeiro: <b>Compartilhar › Adicionar à Tela de Início</b>, e abra pelo ícone.</p>' : ''}
      <div class="btn-row">
        ${pushOn ? '<button class="btn sm ghost" id="pushOff">Desativar</button><button class="btn sm light" style="border:1.5px solid var(--gray-300)" id="pushTeste">Testar</button>' : '<button class="btn sm" id="pushOn">Ativar notificações</button>'}
      </div>
    </section>

    ${!isStandalone ? `<section class="card">
      <h3>Instalar o app</h3>
      ${isIOS ? '<ol class="steps small"><li>Abra este site no <b>Safari</b>.</li><li>Toque em <b>Compartilhar</b> (quadrado com seta).</li><li>Toque em <b>Adicionar à Tela de Início</b>.</li></ol>'
        : `<p class="small muted">Instale o Espaço Due no seu celular para abrir como um app.</p><div><button class="btn sm ghost" id="instalar">Instalar app</button></div>`}
    </section>` : ''}

    ${CFG.whatsapp ? `<a class="card" href="https://wa.me/${esc(CFG.whatsapp.replace(/\D/g, ''))}" target="_blank" rel="noopener"><h3>Falar com o estúdio</h3><p class="small muted">WhatsApp</p></a>` : ''}

    <button class="btn dark block" id="sairConta">Sair da conta</button>`;

  $('#fotoIn', main).addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    const btn = $('#fotoBtn', main);
    btn.textContent = 'Enviando…';
    try {
      const foto = await comprimirFoto(file);
      await updateDoc(doc(db, 'users', S.user.uid), { foto });
      S.perfil.foto = foto;
      fotosCache.set(S.user.uid, foto);
      toast('Foto atualizada.');
      route();
    } catch (e) { toast(errMsg(e), true); btn.textContent = S.perfil.foto ? 'Trocar foto' : 'Adicionar foto'; }
  });
  $('#fotoDel', main)?.addEventListener('click', async () => {
    if (!confirm('Remover sua foto?')) return;
    try {
      await updateDoc(doc(db, 'users', S.user.uid), { foto: deleteField() });
      delete S.perfil.foto;
      fotosCache.set(S.user.uid, '');
      toast('Foto removida.');
      route();
    } catch (e) { toast(errMsg(e), true); }
  });

  aplicarMascara($('#tel', main), 'tel');
  aplicarMascara($('#cpf', main), 'cpf');
  aplicarMascara($('#cep', main), 'cep');

  const cpfIn = $('#cpf', main);
  cpfIn.addEventListener('input', () => cpfIn.setCustomValidity(''));
  cpfIn.addEventListener('blur', () => {
    if (cpfIn.value && !cpfValido(cpfIn.value)) { cpfIn.setCustomValidity('CPF inválido'); cpfIn.reportValidity(); }
  });

  // Ao completar o CEP, preenche rua, bairro, cidade e UF pelo ViaCEP (se der certo).
  const cepIn = $('#cep', main);
  let ultimoCep = soDigitos(cepIn.value);
  cepIn.addEventListener('input', async () => {
    const cep = soDigitos(cepIn.value);
    if (cep.length !== 8 || cep === ultimoCep) return;
    ultimoCep = cep;
    const info = $('#cepInfo', main);
    info.textContent = 'Buscando endereço…';
    const r = await buscarCep(cep);
    if (soDigitos(cepIn.value) !== cep) return;
    if (!r) { info.textContent = 'CEP não encontrado. Preencha o endereço à mão.'; return; }
    info.textContent = '';
    if (r.logradouro) $('#rua', main).value = r.logradouro;
    if (r.bairro) $('#bairro', main).value = r.bairro;
    if (r.localidade) $('#cidade', main).value = r.localidade;
    if (UFS.includes(r.uf)) $('#uf', main).value = r.uf;
    $(r.logradouro ? '#numero' : '#rua', main).focus();
  });

  $('#f', main).addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const v = (id) => $('#' + id, main).value.trim();
    const nome = v('nome');
    const telefone = v('tel');
    const cpf = soDigitos(v('cpf'));
    const nascimento = v('nasc');
    const endereco = {
      cep: soDigitos(v('cep')), rua: v('rua'), numero: v('numero'), complemento: v('compl'),
      bairro: v('bairro'), cidade: v('cidade'), uf: v('uf'),
    };
    const erro = (id, msg) => { toast(msg, true); $('#' + id, main).focus(); };
    if (!nome) return erro('nome', 'Informe seu nome.');
    if (telefone && ![10, 11].includes(soDigitos(telefone).length)) return erro('tel', 'Telefone incompleto. Use DDD + número.');
    if (cpf && !cpfValido(cpf)) return erro('cpf', 'CPF inválido. Confira os números.');
    if (nascimento && (!/^\d{4}-\d{2}-\d{2}$/.test(nascimento) || nascimento < '1900-01-01' || nascimento > hojeISO())) {
      return erro('nasc', 'Data de nascimento inválida.');
    }
    if (endereco.cep && endereco.cep.length !== 8) return erro('cep', 'CEP incompleto.');
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', S.user.uid), { nome, telefone });
      batch.set(privadoRef(S.user.uid), { cpf, nascimento, endereco, atualizadoEm: serverTimestamp() });
      await batch.commit();
      Object.assign(S.perfil, { nome, telefone });
      toast('Perfil salvo.');
      route();
    } catch (e) { toast(errMsg(e), true); }
  });
  $('#pushOn', main)?.addEventListener('click', async () => { if (await ativarNotificacoes()) route(); });
  $('#pushOff', main)?.addEventListener('click', async () => { await desativarNotificacoes(); toast('Notificações desativadas.'); route(); });
  $('#pushTeste', main)?.addEventListener('click', async () => {
    const reg = swReg || (await navigator.serviceWorker.ready);
    reg.showNotification('Espaço Due', { body: 'Tudo certo! Você vai receber os lembretes por aqui.', icon: '/app/img/icon-192.png', badge: '/app/img/icon-192.png' });
  });
  $('#instalar', main)?.addEventListener('click', instalarApp);
  $('#sairConta', main).addEventListener('click', async () => {
    await desativarNotificacoes();
    await signOut(auth);
    location.hash = '';
  });
}

// ------------------------------------------------------------- usuários
function dadosPessoaisHTML(u, p) {
  const e = p?.endereco || {};
  const item = (rotulo, valor) => `<div><dt>${rotulo}</dt><dd>${valor ? esc(valor) : '<span class="muted">não informado</span>'}</dd></div>`;
  const linha1 = [e.rua, e.numero].filter(Boolean).join(', ') + (e.complemento ? ` (${e.complemento})` : '');
  const linha2 = [e.bairro, [e.cidade, e.uf].filter(Boolean).join('/')].filter(Boolean).join(' · ');
  const endereco = [linha1, linha2, e.cep ? 'CEP ' + mascara.cep(e.cep) : ''].filter(Boolean).join('\n');
  return `<dl class="dl">
    ${item('E-mail', u.email)}
    ${item('Telefone', u.telefone)}
    ${item('CPF', p?.cpf ? mascara.cpf(p.cpf) : '')}
    ${item('Nascimento', nascimentoTexto(p?.nascimento))}
    ${item('Endereço', endereco)}
  </dl>`;
}

async function viewUsuarios() {
  if (!isAdmin()) { location.hash = '#/inicio'; return; }
  const main = shell('usuarios', '<div class="empty">Carregando…</div>');
  const s = await getDocs(collection(db, 'users'));
  const users = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.nome || '').localeCompare(b.nome || '', 'pt-BR'));
  const grupo = (r) => users.filter((u) => u.role === r);
  const bloco = (r, titulo) => {
    const lista = grupo(r);
    return `<section class="card"><h3>${titulo} (${lista.length})</h3><div class="people">
      ${lista.length ? lista.map((u) => `<div class="p">
        <div class="info">${avatarHTML(u.nome, u.foto)}<div><b>${esc(u.nome)}</b><small class="muted">${esc(u.email)}${u.telefone ? ' · ' + esc(u.telefone) : ''}</small></div></div>
        <div class="acoes">
          <button type="button" class="btn sm ghost" data-dados="${u.id}" aria-expanded="false">Dados</button>
          <select data-uid="${u.id}" ${u.id === S.user.uid ? 'disabled title="Você não pode mudar o próprio papel"' : ''}>
            ${Object.entries(PAPEIS).map(([k, l]) => `<option value="${k}" ${u.role === k ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
        </div>
        <div class="dados" hidden></div></div>`).join('') : '<p class="muted small">Ninguém por aqui.</p>'}
    </div></section>`;
  };
  main.innerHTML = `
    <div class="page-head"><h1>Pessoas</h1></div>
    <p class="muted small">Todo mundo cria a conta como aluno(a). Para liberar acesso de professor(a) ou administração, mude o papel aqui.</p>
    <input id="busca" placeholder="Buscar por nome ou e-mail">
    ${bloco('admin', 'Administração')}
    ${bloco('professor', 'Professores')}
    ${bloco('aluno', 'Alunos')}`;

  $('#busca', main).addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    $$('.people .p', main).forEach((p) => { p.style.display = p.textContent.toLowerCase().includes(q) ? '' : 'none'; });
  });
  // Dados pessoais: só carregam quando a administração abre (menos leituras e menos exposição).
  $$('button[data-dados]', main).forEach((btn) => btn.addEventListener('click', async () => {
    const box = btn.closest('.p').querySelector('.dados');
    const abrir = box.hidden;
    box.hidden = !abrir;
    btn.setAttribute('aria-expanded', String(abrir));
    if (!abrir || box.dataset.ok) return;
    const u = users.find((x) => x.id === btn.dataset.dados);
    box.innerHTML = '<span class="muted small">Carregando…</span>';
    try {
      const ps = await getDoc(privadoRef(u.id));
      box.innerHTML = dadosPessoaisHTML(u, ps.exists() ? ps.data() : null)
        + (u.foto ? '<div class="btn-row" style="margin-top:10px"><button type="button" class="btn sm danger" data-tirar-foto>Remover foto</button></div>' : '');
      box.dataset.ok = '1';
      // Moderação: a administração pode tirar uma foto inadequada.
      $('[data-tirar-foto]', box)?.addEventListener('click', async () => {
        if (!confirm(`Remover a foto de ${u.nome}?`)) return;
        try {
          await updateDoc(doc(db, 'users', u.id), { foto: deleteField() });
          fotosCache.set(u.id, '');
          if (u.id === S.user.uid) delete S.perfil.foto;
          toast('Foto removida.');
          route();
        } catch (e) { toast(errMsg(e), true); }
      });
    } catch (e) { box.innerHTML = `<span class="small" style="color:var(--danger)">${esc(errMsg(e))}</span>`; }
  }));
  $$('select[data-uid]', main).forEach((sel) => sel.addEventListener('change', async () => {
    try {
      await updateDoc(doc(db, 'users', sel.dataset.uid), { role: sel.value });
      toast('Papel atualizado.');
      route();
    } catch (e) { toast(errMsg(e), true); }
  }));
}
