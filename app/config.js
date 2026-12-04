// =====================================================================
//  Configuração do app Espaço Due
//  Cole aqui os dados do SEU projeto Firebase (Console do Firebase >
//  Configurações do projeto > Geral > Seus apps > App da Web > Config).
// =====================================================================
self.APP_CONFIG = {
  firebase: {
    apiKey: "AIzaSyBNG-xyCQdlAGizwoGbtjFODY5xe11PebY",
    authDomain: "app-due.firebaseapp.com",
    projectId: "app-due",
    storageBucket: "app-due.firebasestorage.app",
    messagingSenderId: "343471134396",
    appId: "1:343471134396:web:ae4f2abf7c7fb7115ae2b9"
  },

  // Console do Firebase > Configurações do projeto > Cloud Messaging >
  // Configuração da Web > Certificados push da Web > "Par de chaves".
  vapidKey: "BH05VhM4vPzcfDuANuvY0dXBbsHUiJzkgOPQbI6hY46IPXc7mSHgOT8aLkWZHEmq6OIXcZuI485aESXzPy-akyA",

  // API da agenda (Worker espaco-due-notificacoes): cancelar, repor, chamada, matrículas, turmas e feriados.
  apiUrl: "https://espaco-due-notificacoes.willrogergomes.workers.dev/api",

  // Quantos minutos antes da aula o lembrete chega (só informativo no app;
  // o valor que vale é o REMINDER_MINUTES do Worker).
  lembreteMinutos: 60,

  // Contato do estúdio mostrado no perfil (opcional).
  whatsapp: "",

  // Só para testes locais com o Firebase Emulator. Deixe false em produção.
  useEmulators: false
};
