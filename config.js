// Cockroach Multi-Session Bot config (env se change hota hai)
require('dotenv').config();

const admins = (process.env.ADMIN_NUMBERS || '923448104519')
  .split(',').map(s => s.replace(/\D/g, '')).filter(Boolean);

global.BOT_PREFIX = process.env.BOT_PREFIX || '.';
global.owners = admins.map(n => n + '@s.whatsapp.net');
global.dev = global.owners.slice();
global.adminNumbers = admins;
global.menuImage = process.env.MENU_IMAGE || 'https://cockroach-daily-tools.vercel.app/assets/cockroach-avatar.jpg';
global.ownerName = 'Cockroach';

module.exports = {
  port: process.env.PORT || process.env.SERVER_PORT || 8000,
  maxSessions: parseInt(process.env.MAX_SESSIONS || '10', 10),
  maxRamMB: parseInt(process.env.MAX_RAM_MB || '1200', 10),
  adminToken: process.env.ADMIN_TOKEN || '',
  admins,
};
