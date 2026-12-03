import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';
import os from 'os';
import { registerSocketHandlers } from './src/socket.js';
import { cleanIp, getHistoryForIp, loadAllHistory } from './src/data/orderHistory.js';
import { 
  PRESET_RESTAURANTS, 
  POPULAR_BANKS,
  addRestaurant,
  updateRestaurant,
  deleteRestaurant,
  addDishToRestaurant,
  updateDish,
  deleteDish
} from './src/data/presets.js';

dotenv.config();

const app = express();
if (process.env.TRUST_PROXY === 'true') {
  app.set('trust proxy', 1);
}
const httpServer = createServer(app);

// CORS configuration for REST & WebSockets
const ALLOWED_ORIGIN = process.env.CLIENT_URL || '*';

const io = new Server(httpServer, {
  cors: {
    origin: ALLOWED_ORIGIN,
    methods: ['GET', 'POST', 'PUT', 'DELETE']
  }
});

app.use(cors({ origin: ALLOWED_ORIGIN }));
app.use(express.json());

// Helper: Automatically detect Wi-Fi / LAN IPv4 address for mobile QR scanning
function getLocalLanIp() {
  const interfaces = os.networkInterfaces();
  let fallbackIp = null;

  for (const [name, netList] of Object.entries(interfaces)) {
    if (!netList) continue;
    for (const net of netList) {
      if (net.family === 'IPv4' && !net.internal) {
        // Ignore VirtualBox / VMware / APIPA addresses
        if (net.address.startsWith('169.254.') || net.address.startsWith('192.168.56.')) {
          continue;
        }
        // Prioritize Wi-Fi / Wireless interfaces
        if (/wi-fi|wireless|wlan/i.test(name)) {
          return net.address;
        }
        if (!fallbackIp) {
          fallbackIp = net.address;
        }
      }
    }
  }
  return fallbackIp || 'localhost';
}

// ------------------------------------------------------------------
// REST Endpoints (Public)
// ------------------------------------------------------------------
app.get('/api/health', (req, res) => {
  res.json({
    status: 'online',
    service: 'WebChiaTienQR - Realtime Group Order & Split Bill',
    lanIp: getLocalLanIp(),
    uptime: process.uptime(),
    timestamp: new Date()
  });
});

app.get('/api/network-info', (req, res) => {
  res.json({
    lanIp: getLocalLanIp(),
    serverPort: process.env.PORT || 4000,
    clientPort: 3000
  });
});

app.get('/api/presets', (req, res) => {
  res.json(PRESET_RESTAURANTS);
});

app.get('/api/banks', (req, res) => {
  res.json(POPULAR_BANKS);
});

// ------------------------------------------------------------------
// Order History based on Client IP Address (Auto-saved when last member pays)
// Strict Privacy: Only participants of the room can view their records.
// Encrypted at rest in storage via AES-256-GCM.
// ------------------------------------------------------------------
app.get('/api/history', (req, res) => {
  const trustProxy = process.env.TRUST_PROXY === 'true';
  const forwarded = trustProxy ? req.headers['x-forwarded-for'] : null;
  const rawIp = forwarded ? forwarded.split(',')[0].trim() : (req.socket.remoteAddress || req.ip);
  const clientIp = cleanIp(rawIp);

  const userOrders = getHistoryForIp(clientIp).map(({ participantIps, ...rest }) => rest);
  res.json({
    success: true,
    clientIp,
    encryptedStorage: 'AES-256-GCM',
    privacyMode: 'PARTICIPANTS_ONLY',
    totalOrders: userOrders.length,
    totalSpent: userOrders.reduce((sum, o) => sum + (o.finalAmount || 0), 0),
    orders: userOrders
  });
});

// ------------------------------------------------------------------
// REST Endpoints (Dedicated Admin Portal)
// ------------------------------------------------------------------
// 1. Get all restaurants & menus
app.get('/api/admin/restaurants', (req, res) => {
  res.json({ success: true, data: PRESET_RESTAURANTS });
});

// 2. Add restaurant
app.post('/api/admin/restaurants', (req, res) => {
  const { name, category, image, address } = req.body;
  if (!name) return res.status(400).json({ success: false, message: 'Tên quán là bắt buộc!' });
  const created = addRestaurant({ name, category, image, address });
  io.emit('global_catalog_updated', PRESET_RESTAURANTS);
  res.status(201).json({ success: true, data: created });
});

// 3. Update restaurant
app.put('/api/admin/restaurants/:id', (req, res) => {
  const updated = updateRestaurant(req.params.id, req.body);
  if (!updated) return res.status(404).json({ success: false, message: 'Không tìm thấy quán!' });
  io.emit('global_catalog_updated', PRESET_RESTAURANTS);
  res.json({ success: true, data: updated });
});

// 4. Delete restaurant
app.delete('/api/admin/restaurants/:id', (req, res) => {
  const ok = deleteRestaurant(req.params.id);
  if (!ok) return res.status(404).json({ success: false, message: 'Không tìm thấy quán!' });
  io.emit('global_catalog_updated', PRESET_RESTAURANTS);
  res.json({ success: true, message: 'Đã xóa quán thành công!' });
});

// 5. Add dish to restaurant
app.post('/api/admin/restaurants/:id/dishes', (req, res) => {
  const { name, price, image, category, desc } = req.body;
  if (!name) return res.status(400).json({ success: false, message: 'Tên món là bắt buộc!' });
  const dish = addDishToRestaurant(req.params.id, { name, price, image, category, desc });
  if (!dish) return res.status(404).json({ success: false, message: 'Không tìm thấy quán!' });
  io.emit('global_catalog_updated', PRESET_RESTAURANTS);
  res.status(201).json({ success: true, data: dish });
});

// 6. Update dish
app.put('/api/admin/restaurants/:id/dishes/:dishId', (req, res) => {
  const updated = updateDish(req.params.id, req.params.dishId, req.body);
  if (!updated) return res.status(404).json({ success: false, message: 'Không tìm thấy món ăn!' });
  io.emit('global_catalog_updated', PRESET_RESTAURANTS);
  res.json({ success: true, data: updated });
});

// 7. Delete dish
app.delete('/api/admin/restaurants/:id/dishes/:dishId', (req, res) => {
  const ok = deleteDish(req.params.id, req.params.dishId);
  if (!ok) return res.status(404).json({ success: false, message: 'Không tìm thấy món ăn!' });
  io.emit('global_catalog_updated', PRESET_RESTAURANTS);
  res.json({ success: true, message: 'Đã xóa món ăn thành công!' });
});

// ------------------------------------------------------------------
// Register Real-time WebSocket Event Handlers
// ------------------------------------------------------------------
registerSocketHandlers(io);

// ------------------------------------------------------------------
// Server Startup
// ------------------------------------------------------------------
const PORT = process.env.PORT || 4000;

httpServer.listen(PORT, '0.0.0.0', () => {
  const lanIp = getLocalLanIp();
  console.log(`=======================================================`);
  console.log(`🚀 WEBCHIATIENQR SERVER RUNNING ON PORT ${PORT}`);
  console.log(`📡 WebSocket Engine ready on ws://0.0.0.0:${PORT}`);
  console.log(`📱 Mobile LAN Access: http://${lanIp}:3000`);
  console.log(`🛠️ Admin REST APIs active on http://${lanIp}:${PORT}/api/admin/restaurants`);
  console.log(`=======================================================`);
});

export { app, httpServer, io };
