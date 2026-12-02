// =====================================================================
//  Configuração do app Espaço Due
//  Cole aqui os dados do SEU projeto Firebase (Console do Firebase >
//  Configurações do projeto > Geral > Seus apps > App da Web > Config).
// =====================================================================
self.APP_CONFIG = {
  firebase: {
    apiKey: "COLE_AQUI",
    authDomain: "SEU-PROJETO.firebaseapp.com",
    projectId: "SEU-PROJETO",
    storageBucket: "SEU-PROJETO.firebasestorage.app",
    messagingSenderId: "000000000000",
    appId: "1:000000000000:web:0000000000000000"
  },

  // Console do Firebase > Configurações do projeto > Cloud Messaging >
  // Configuração da Web > Certificados push da Web > "Par de chaves".
  vapidKey: "COLE_AQUI_A_CHAVE_VAPID",

  // Quantos minutos antes da aula o lembrete chega (só informativo no app;
  // o valor que vale é o REMINDER_MINUTES do Worker).
  lembreteMinutos: 60,

  // Contato do estúdio mostrado no perfil (opcional).
  whatsapp: "",

  // Só para testes locais com o Firebase Emulator. Deixe false em produção.
  useEmulators: false
};
