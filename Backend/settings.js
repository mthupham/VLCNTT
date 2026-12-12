// Node-RED settings cho Render.com
// - Cong lay tu bien PORT cua Render
// - Editor chi bat khi co ADMIN_PASSWORD_HASH (dang nhap bang mat khau), dat o /admin
// - Khong luu bi mat trong repo: moi key lay tu Environment cua Render

require("dotenv").config({
    path: __dirname + "/.env"
});

const adminHash = process.env.ADMIN_PASSWORD_HASH;

const corsOrigins = [
  "http://127.0.0.1:5500",
  "http://localhost:5500",
    "https://aerosense-frontend.vercel.app",
  ...(process.env.CORS_ORIGINS || "")
    .split(",")
    .map(s => s.trim())
    .filter(Boolean)
];

console.log("AEROSENSE SETTINGS.JS LOADED");
module.exports = {
  flowFile: 'flows.json',
  uiPort: process.env.PORT || 1880,

  // Neu khong dat mat khau -> TAT HAN editor (backend van chay binh thuong)
  httpAdminRoot: adminHash ? '/admin' : false,
/*   adminAuth: adminHash ? {
    type: 'credentials',
    users: [{
      username: process.env.ADMIN_USER || 'admin',
      password: adminHash,
      permissions: '*'
    }]
  } : undefined, */

  // Trang web (/home, /mainmenu, /api/...) phuc vu o goc "/"
  httpNodeRoot: '/',

  httpNodeCors: {
    origin: corsOrigins,
    methods: "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS",
    allowedHeaders: [
        "Authorization",
        "Content-Type",
        "apikey"
    ],
    optionsSuccessStatus: 204
},

  credentialSecret: process.env.CREDENTIAL_SECRET || false,
  editorTheme: { projects: { enabled: false } },
  functionExternalModules: false,
  logging: { console: { level: 'info', metrics: false, audit: false } }
};
