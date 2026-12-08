// Espaço Due — PWA (HTML + JS puro, sem etapa de build)
// As telas do agendamento (aluno, professor e admin) ficam em agenda.js.
import { criarAgenda, papeis, papelTexto } from './agenda.js';
import { criarFisio } from './fisio.js';
const FB = 'https://www.gstatic.com/firebasejs/13.4.0';
const { initializeApp } = await import(`${FB}/firebase-app.js`);
const {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  GoogleAuthProvider, signInWithPopup, signOut, updateProfile, sendPasswordResetEmail, connectAuthEmulator,
} = await import(`${FB}/firebase-auth.js`);
const {
  getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, deleteDoc, addDoc,
  collection, query, where, orderBy, limit, getDocs, onSnapshot, serverTimestamp, writeBatch, deleteField,
} = await import(`${FB}/firebase-firestore.js`);

const CFG = self.APP_CONFIG || {};
const app$ = document.getElementById('app');

// ------------------------------------------------------------------ utils
const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const DIAS_LONGOS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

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
  mais: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>',
  repor: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/></svg>',
  ficha: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 3v2h6V3M12 9v6M9 12h6"/></svg>',
  cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>',
};

// ---------------------------------------------------------- horários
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
// Papéis: flags acumuláveis (isAdmin/isTeacher/isStudent) ou o campo "role" antigo.
const isAdmin = () => papeis(S.perfil).admin;
const isProf = () => papeis(S.perfil).prof;
const isStaff = () => isAdmin() || isProf();
const isFisio = () => papeis(S.perfil).fisio;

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
        isStudent: true,
        criadoEm: serverTimestamp(),
      };
      await setDoc(ref, novo);
      snap = await getDoc(ref);
    }
    S.perfil = { id: user.uid, ...snap.data() };
    if (!papeis(S.perfil).ativo) return renderInativo();
    if (!location.hash || location.hash === '#/') location.hash = '#/inicio';
    route();
    renovarTokenPush();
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

function renderInativo() {
  app$.innerHTML = `
    <div class="login">
      <img class="logo" src="/app/img/logo-dark.png" alt="Espaço Due">
      <div class="panel" style="text-align:center">
        <h2>Conta inativa</h2>
        <p style="color:#cfd6d6">Sua conta está inativa no momento. Fale com o estúdio para reativar.</p>
        <button class="btn block" id="sairConta">Sair</button>
      </div>
    </div>`;
  $('#sairConta').addEventListener('click', () => signOut(auth));
}

// ---------------------------------------------------------------- shell
// O menu muda com o papel: Admin vê a gestão; professor, o dia e a chamada; aluno, as aulas.
function menu() {
  const p = papeis(S.perfil);
  // Fisioterapeuta (sem ser Admin) ganha "Fichas" no lugar do Mural; o Admin acha a fisioterapia em "Mais".
  if (p.fisio && !p.admin) {
    const fichas = ['fisio', 'Fichas', icon.ficha];
    if (!p.prof && !p.aluno) return [['inicio', 'Início', icon.home], fichas, ['mural', 'Mural', icon.mural], ['perfil', 'Perfil', icon.perfil]];
    return menuBase().map((it) => (it[0] === 'mural' ? fichas : it));
  }
  return menuBase();
}
function menuBase() {
  if (isAdmin()) {
    return [['inicio', 'Painel', icon.home], ['agenda', 'Agenda', icon.cal], ['turmas', 'Turmas', icon.turmas],
      ['usuarios', 'Pessoas', icon.users], ['mais', 'Mais', icon.mais]];
  }
  if (isProf()) {
    return [['inicio', 'Hoje', icon.home], ['agenda', 'Agenda', icon.cal], ['turmas', 'Turmas', icon.turmas],
      ['mural', 'Mural', icon.mural], ['perfil', 'Perfil', icon.perfil]];
  }
  return [['inicio', 'Início', icon.home], ['aulas', 'Aulas', icon.cal], ['repor', 'Repor', icon.repor],
    ['mural', 'Mural', icon.mural], ['perfil', 'Perfil', icon.perfil]];
}
function shell(rota, conteudo) {
  const nav = menu();
  // Telas fora do menu (ex.: Mural e Perfil do Admin) acendem o item "Mais".
  if (!nav.some(([k]) => k === rota) && nav.some(([k]) => k === 'mais')) rota = 'mais';
  app$.innerHTML = `
    <header class="topbar">
      <a href="#/inicio"><img src="/app/img/logo-dark.png" alt="Espaço Due"></a>
      <a class="me" href="#/perfil"><div class="who"><b>${esc(S.perfil.nome)}</b><br>${esc(papelTexto(S.perfil))}</div>${avatarHTML(S.perfil.nome, S.perfil.foto)}</a>
    </header>
    <main id="main">${conteudo}</main>
    <nav class="nav">
      ${nav.map(([k, l, i]) => `<a href="#/${k}" class="${rota === k ? 'on' : ''}">${i}<span>${l}</span></a>`).join('')}
    </nav>`;
  scrollTo(0, 0);
  return $('#main');
}

const agenda = criarAgenda({
  db, auth, S, CFG, shell, toast, errMsg, esc, $, $$, avatarHTML, fotosDe, icon, dadosPessoaisHTML, privadoRef,
  route: () => route(),
});

const fisio = criarFisio({
  db, S, shell, toast, errMsg, esc, $, $$, avatarHTML, modal: agenda.modal, acao: agenda.acao, todosUsuarios: agenda.todosUsuarios,
  route: () => route(),
});

const routes = [
  [/^#\/inicio$/, viewInicio],
  ...fisio.routes,
  [/^#\/mural$/, viewMural],
  [/^#\/perfil$/, viewPerfil],
  ...agenda.routes,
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

// ---------------------------------------------------------------- início
async function viewInicio() {
  const main = shell('inicio', '<div class="empty">Carregando…</div>');
  // Só fisioterapeuta (sem turmas nem aulas): o início leva direto às fichas.
  const soFisio = isFisio() && !isStaff() && !papeis(S.perfil).aluno;
  const [r, noticias] = await Promise.all([
    soFisio ? { hero: 'Bom atendimento hoje.', html: '<section class="card aqua"><h3>Fisioterapia</h3><p class="small">Abra a ficha do(a) paciente para registrar a evolução do atendimento.</p><div class="btn-row"><a class="btn sm" href="#/fisio">Fichas dos pacientes</a></div></section>' } : agenda.inicio(),
    getDocs(query(collection(db, 'noticias'), orderBy('criadoEm', 'desc'), limit(3))),
  ]);
  if (!main.isConnected) return; // a pessoa já mudou de tela
  const primeiroNome = (S.perfil.nome || '').split(' ')[0];
  main.innerHTML = `
    <section class="card hero">
      <h1 style="font-size:1.4rem">Olá, ${esc(primeiroNome)}!</h1>
      <p class="muted">${r.hero}</p>
    </section>
    ${avisoNotificacoesHTML()}
    ${r.html}
    <section class="list">
      <div class="page-head"><h2>Mural</h2><a href="#/mural" class="small">Ver tudo</a></div>
      ${noticias.docs.length ? noticias.docs.map((n) => noticiaHTML({ id: n.id, ...n.data() }, false)).join('') : '<div class="card empty">Nenhuma notícia ainda.</div>'}
    </section>`;
  ligarAvisoNotificacoes(main);
  r.ligar?.(main);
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
// O token do FCM muda de tempos em tempos (e o servidor apaga os que deixam de valer).
// Se o aparelho só registrasse o token ao tocar em "Ativar", ele continuaria mostrando
// "ativadas" sem receber nada. Por isso, a cada abertura do app, confere o token atual
// e o grava de novo em tokens/{token} na conta de quem está logado.
async function renovarTokenPush({ mostrarErro = false } = {}) {
  const antigo = localStorage.getItem('due.pushToken');
  if (!antigo || !pushSuportado() || Notification.permission !== 'granted') return;
  try {
    const { getMessaging, getToken, isSupported } = await import(`${FB}/firebase-messaging.js`);
    if (!(await isSupported())) return;
    const reg = swReg || (await navigator.serviceWorker.ready);
    const token = await getToken(getMessaging(fbApp), { vapidKey: CFG.vapidKey, serviceWorkerRegistration: reg });
    if (!token) return;
    await setDoc(doc(db, 'tokens', token), {
      uid: S.user.uid,
      plataforma: isIOS ? 'ios' : /android/i.test(navigator.userAgent) ? 'android' : 'web',
      atualizadoEm: serverTimestamp(),
    });
    if (token !== antigo) {
      await deleteDoc(doc(db, 'tokens', antigo)).catch(() => {});
      localStorage.setItem('due.pushToken', token);
    }
  } catch (e) {
    console.warn('renovar token de notificação', e);
    if (mostrarErro) throw new Error(`Não consegui registrar este aparelho: ${e?.code || ''} ${e?.message || e}`);
  }
}

// Pede ao servidor para mandar uma notificação de verdade (pelo FCM) para os aparelhos desta conta.
async function testarPushServidor() {
  const base = String(CFG.apiUrl || '').replace(/\/$/, '');
  const r = await fetch(`${base}/push-teste`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await auth.currentUser.getIdToken()}`, 'content-type': 'application/json' },
    body: '{}',
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j.erro || `Erro ${r.status}`);
  return j.resultado;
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
    // Com o app aberto, o navegador não mostra a notificação sozinho: mostramos aqui,
    // senão quem está com o app na tela (ex.: quem acabou de publicar no mural) não vê nada.
    onMessage(getMessaging(fbApp), async (p) => {
      const n = p.data?.title ? p.data : (p.notification || {});
      toast(`${n.title || 'Espaço Due'}: ${n.body || ''}`);
      try {
        const reg = swReg || (await navigator.serviceWorker.ready);
        await reg.showNotification(n.title || 'Espaço Due', {
          body: n.body || '', icon: '/app/img/icon-192.png', badge: '/app/img/icon-192.png',
          data: { link: p.data?.link || p.fcmOptions?.link || '/app/' },
        });
      } catch (e) { console.warn(e); }
    });
  } catch (e) { console.warn(e); }
}

// ---------------------------------------------------------------- mural
function noticiaHTML(n, comAcoes) {
  const podeApagar = comAcoes && (isAdmin() || n.autorId === S.user.uid);
  return `<article class="card news">
    <h3>${esc(n.titulo)}</h3>
    <p class="body">${esc(n.texto)}</p>
    ${comAcoes && isStaff() ? pushStatusHTML(n) : ''}
    <div class="foot"><span>${esc(n.autorNome || 'Espaço Due')} · ${esc(dataTexto(n.criadoEm))}</span>
    ${podeApagar ? `<button class="btn sm danger" data-apagar="${n.id}">Apagar</button>` : ''}</div>
  </article>`;
}

// Para a equipe: mostra se a notificação da notícia já saiu (o servidor envia a cada 5 minutos).
function pushStatusHTML(n) {
  if (n.pushStatus === 'enviado') {
    const quando = n.pushEm ? ` em ${new Date(n.pushEm.toDate ? n.pushEm.toDate() : n.pushEm).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : '';
    const qtd = n.pushEnviados != null ? ` para ${n.pushEnviados} de ${n.pushAparelhos ?? '?'} aparelho(s)` : '';
    const erro = n.pushErro ? `<br>Falhou em algum aparelho: ${esc(n.pushErro)}` : '';
    return `<p class="small muted">🔔 Notificação enviada${qtd}${quando}.${erro}</p>`;
  }
  if (n.pushStatus !== 'pendente') return '';
  const criado = n.criadoEm?.toDate ? n.criadoEm.toDate().getTime() : Date.now();
  const atrasada = Date.now() - criado > 15 * 60000;
  return `<p class="small ${atrasada ? '' : 'muted'}">🔔 Notificação na fila${atrasada ? ': o servidor ainda não enviou. Avise o suporte (o agendamento do Worker pode estar parado).' : ', sai em até 5 minutos.'}</p>`;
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
    ${isAdmin() ? `<section class="card">
      <h3>Envio das notificações</h3>
      <p class="small muted" id="cronInfo">O servidor envia lembretes e notícias sozinho a cada 5 minutos. Toque para enviar o que estiver na fila agora e conferir se o envio automático está rodando.</p>
      <div class="btn-row"><button class="btn sm" id="enviarAgora">Enviar agora</button></div>
    </section>` : ''}
    <div class="list" id="lista"><div class="empty">Carregando…</div></div>`;

  $('#enviarAgora', main)?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    const info = $('#cronInfo', main);
    try {
      const r = await agenda.api('notificacoes/agora');
      const res = r.resultado || {};
      const min = r.ultimoCron ? Math.round((Date.now() - Date.parse(r.ultimoCron)) / 60000) : null;
      const hora = r.ultimoCron ? new Date(r.ultimoCron).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
      const cron = min == null
        ? '⚠️ O envio automático nunca rodou (o agendamento do servidor está parado).'
        : min > 15 ? `⚠️ O envio automático rodou pela última vez às ${hora} (há ${min} min): está parado.`
          : `✅ O envio automático está rodando (última vez às ${hora}).`;
      let errosCron = [];
      try { errosCron = JSON.parse(r.ultimoCronResumo || '{}').erros || []; } catch { /* resumo cortado */ }
      const erros = (res.erros || []).length ? ` Erros: ${res.erros.join(' | ')}` : '';
      const erroAuto = errosCron.length ? ` Erros no envio automático: ${errosCron.join(' | ')}` : '';
      info.textContent = `${cron} Agora: ${res.noticias || 0} notícia(s) e ${res.lembretes || 0} lembrete(s), ${res.envios || 0} notificação(ões) enviada(s).${erros}${erroAuto}`;
      toast('Envio feito.');
    } catch (err) { info.textContent = errMsg(err); toast(errMsg(err), true); }
    e.target.disabled = false;
  });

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
      if (push) {
        // Envia na hora pelo servidor; se falhar, o envio automático (a cada 5 min) manda depois.
        toast('Publicado! Enviando a notificação…');
        agenda.api('mural/enviar')
          .then((r) => toast(r.erros?.length ? `Publicado. Notificação com erro: ${r.erros[0]}` : `Publicado e notificação enviada para ${r.envios} aparelho(s).`, !!r.erros?.length))
          .catch(() => toast('Publicado! A notificação sai em alguns minutos.'));
      } else toast('Publicado!');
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
        <div><b>${esc(S.perfil.nome)}</b><br><span class="badge">${esc(papelTexto(S.perfil))}</span>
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
  $('#pushTeste', main)?.addEventListener('click', async (e) => {
    // Teste completo: servidor -> Firebase -> este aparelho. Se falhar, mostra o motivo.
    e.target.disabled = true;
    try {
      await renovarTokenPush({ mostrarErro: true });
      let r = await testarPushServidor();
      if (!r.aparelhos || (r.removidos && !r.enviados)) {
        // O Firebase recusou o cadastro deste aparelho (ficou velho): gera um novo e testa de novo.
        toast('Renovando o cadastro deste aparelho…');
        await desativarNotificacoes();
        if (!(await ativarNotificacoes())) { e.target.disabled = false; return; }
        r = await testarPushServidor();
      }
      if (!r.aparelhos) toast('Nenhum aparelho registrado nesta conta. Desative e ative as notificações de novo.', true);
      else if (r.enviados) toast(`Notificação enviada para ${r.enviados} aparelho(s). Ela deve chegar em instantes.`);
      else {
        // Mostra o motivo na tela (o toast some rápido demais para ler um erro longo)
        const motivo = (r.erros || []).join(' | ') || 'token inválido, ative de novo';
        e.target.closest('section').insertAdjacentHTML('beforeend', `<p class="small" style="word-break:break-word">O servidor não conseguiu enviar: ${esc(motivo)}</p>`);
        toast('O servidor não conseguiu enviar. Veja o motivo abaixo.', true);
      }
    } catch (err) { toast(errMsg(err), true); }
    e.target.disabled = false;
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
