hereconst express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs-extra');

const app = express();
const server = http.createServer(app);
const io = socketIo(server);

const PORT = 3000;

// Middleware
app.use(express.json());
app.use(express.static('public'));
app.use('/uploads', express.static('uploads'));

// File upload setup
const imageStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, 'uploads/images/'),
  filename: (req, file, cb) => cb(null, Date.now() + '-' + file.originalname)
});

const fileStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, 'uploads/files/'),
  filename: (req, file, cb) => cb(null, Date.now() + '-' + file.originalname)
});

const uploadImage = multer({ storage: imageStorage });
const uploadFile = multer({ storage: fileStorage });

// Ensure directories exist
fs.ensureDirSync('uploads/images');
fs.ensureDirSync('uploads/files');

// Load/Save JSON data
const DATA_FILE = './data.json';

function loadData() {
  if (!fs.existsSync(DATA_FILE)) {
    return { 
      users: [], 
      messages: [], 
      cases: [],
      rooms: [],
      notifications: [],
      stats: {
        totalMessages: 0,
        totalCases: 0,
        totalUsers: 0
      }
    };
  }
  return JSON.parse(fs.readFileSync(DATA_FILE));
}

function saveData(data) {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

// Helper functions
function findUserByEmail(email) {
  const data = loadData();
  return data.users.find(u => u.email === email);
}

function findUserById(id) {
  const data = loadData();
  return data.users.find(u => u.id === id);
}

// Initialize default admin if not exists
async function initAdmin() {
  const data = loadData();
  const adminExists = data.users.find(u => u.role === 'admin');
  if (!adminExists) {
    const hashedPassword = await bcrypt.hash('admin123', 10);
    data.users.push({
      id: uuidv4(),
      name: 'Admin',
      email: 'admin@dentalconnect.com',
      password: hashedPassword,
      role: 'admin',
      specialty: 'Administrator',
      clinicName: 'Dental Connect',
      avatar: null,
      bio: 'System Administrator',
      experience: 0,
      createdAt: new Date().toISOString()
    });
    saveData(data);
    console.log('Admin created: admin@dentalconnect.com / admin123');
  }
}

// ========== API ENDPOINTS ==========

// Register
app.post('/api/register', async (req, res) => {
  const { name, email, password, clinicName, specialty, experience, bio } = req.body;
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'Name, email, password required' });
  }
  const data = loadData();
  if (findUserByEmail(email)) {
    return res.status(400).json({ error: 'Email already registered' });
  }
  const hashedPassword = await bcrypt.hash(password, 10);
  const newUser = {
    id: uuidv4(),
    name,
    email,
    password: hashedPassword,
    role: 'user',
    clinicName: clinicName || '',
    specialty: specialty || 'General Dentist',
    experience: parseInt(experience) || 0,
    bio: bio || '',
    avatar: null,
    createdAt: new Date().toISOString(),
    online: false,
    lastSeen: new Date().toISOString()
  };
  data.users.push(newUser);
  data.stats.totalUsers++;
  saveData(data);
  res.json({ success: true, userId: newUser.id, name: newUser.name });
});

// Login
app.post('/api/login', async (req, res) => {
  const { email, password } = req.body;
  const user = findUserByEmail(email);
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });
  const valid = await bcrypt.compare(password, user.password);
  if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
  
  // Update online status
  user.online = true;
  user.lastSeen = new Date().toISOString();
  saveData(loadData());
  
  res.json({ success: true, userId: user.id, name: user.name, role: user.role });
});

// Get all users (with filtering)
app.get('/api/users', (req, res) => {
  const data = loadData();
  const { specialty, search } = req.query;
  let users = data.users.map(u => ({ 
    id: u.id, 
    name: u.name, 
    specialty: u.specialty,
    clinicName: u.clinicName,
    experience: u.experience,
    avatar: u.avatar,
    online: u.online,
    role: u.role
  }));
  
  if (specialty && specialty !== 'all') {
    users = users.filter(u => u.specialty === specialty);
  }
  if (search) {
    users = users.filter(u => u.name.toLowerCase().includes(search.toLowerCase()));
  }
  
  res.json(users);
});

// Get user profile
app.get('/api/users/:id', (req, res) => {
  const user = findUserById(req.params.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const { password, ...profile } = user;
  res.json(profile);
});

// Update user profile
app.put('/api/users/:id', uploadImage.single('avatar'), async (req, res) => {
  const userId = req.params.id;
  const data = loadData();
  const userIndex = data.users.findIndex(u => u.id === userId);
  if (userIndex === -1) return res.status(404).json({ error: 'User not found' });
  
  const { name, clinicName, specialty, experience, bio } = req.body;
  if (name) data.users[userIndex].name = name;
  if (clinicName) data.users[userIndex].clinicName = clinicName;
  if (specialty) data.users[userIndex].specialty = specialty;
  if (experience) data.users[userIndex].experience = parseInt(experience);
  if (bio) data.users[userIndex].bio = bio;
  if (req.file) data.users[userIndex].avatar = `/uploads/images/${req.file.filename}`;
  
  saveData(data);
  res.json({ success: true, user: data.users[userIndex] });
});

// Get messages (private)
app.get('/api/messages/:userId1/:userId2', (req, res) => {
  const data = loadData();
  const { userId1, userId2 } = req.params;
  const messages = data.messages.filter(m =>
    (m.from === userId1 && m.to === userId2) ||
    (m.from === userId2 && m.to === userId1)
  ).sort((a,b) => new Date(a.timestamp) - new Date(b.timestamp));
  res.json(messages);
});

// Send private message
app.post('/api/messages', uploadFile.single('file'), async (req, res) => {
  const { from, to, text } = req.body;
  const fileUrl = req.file ? `/uploads/files/${req.file.filename}` : null;
  const fileName = req.file ? req.file.originalname : null;
  
  const data = loadData();
  const newMessage = {
    id: uuidv4(),
    from,
    to,
    text: text || '',
    fileUrl,
    fileName,
    timestamp: new Date().toISOString(),
    read: false,
    type: fileUrl ? 'file' : 'text'
  };
  data.messages.push(newMessage);
  data.stats.totalMessages++;
  saveData(data);
  
  // Emit real-time notification
  io.to(to).emit('new_message', { from, message: newMessage });
  io.to(from).emit('message_sent', newMessage);
  
  res.json(newMessage);
});

// Get rooms
app.get('/api/rooms', (req, res) => {
  const data = loadData();
  res.json(data.rooms);
});

// Create room
app.post('/api/rooms', (req, res) => {
  const { name, description, createdBy } = req.body;
  const data = loadData();
  const newRoom = {
    id: uuidv4(),
    name,
    description,
    createdBy,
    members: [createdBy],
    messages: [],
    createdAt: new Date().toISOString()
  };
  data.rooms.push(newRoom);
  saveData(data);
  res.json(newRoom);
});

// Join room
app.post('/api/rooms/:roomId/join', (req, res) => {
  const { roomId } = req.params;
  const { userId } = req.body;
  const data = loadData();
  const room = data.rooms.find(r => r.id === roomId);
  if (!room) return res.status(404).json({ error: 'Room not found' });
  if (!room.members.includes(userId)) {
    room.members.push(userId);
    saveData(data);
  }
  res.json(room);
});

// Get room messages
app.get('/api/rooms/:roomId/messages', (req, res) => {
  const data = loadData();
  const room = data.rooms.find(r => r.id === req.params.roomId);
  if (!room) return res.status(404).json({ error: 'Room not found' });
  res.json(room.messages || []);
});

// Send room message
app.post('/api/rooms/:roomId/messages', uploadFile.single('file'), (req, res) => {
  const { roomId } = req.params;
  const { from, text } = req.body;
  const fileUrl = req.file ? `/uploads/files/${req.file.filename}` : null;
  const fileName = req.file ? req.file.originalname : null;
  
  const data = loadData();
  const room = data.rooms.find(r => r.id === roomId);
  if (!room) return res.status(404).json({ error: 'Room not found' });
  
  const newMessage = {
    id: uuidv4(),
    from,
    text: text || '',
    fileUrl,
    fileName,
    timestamp: new Date().toISOString(),
    type: fileUrl ? 'file' : 'text'
  };
  room.messages.push(newMessage);
  saveData(data);
  
  // Broadcast to room members
  room.members.forEach(memberId => {
    io.to(memberId).emit('room_message', { roomId, message: newMessage });
  });
  
  res.json(newMessage);
});

// Get cases
app.get('/api/cases', (req, res) => {
  const data = loadData();
  res.json(data.cases.sort((a,b) => new Date(b.createdAt) - new Date(a.createdAt)));
});

// Share case
app.post('/api/cases', uploadImage.single('caseImage'), (req, res) => {
  const { dentistId, dentistName, description, diagnosis, treatment } = req.body;
  const imageUrl = req.file ? `/uploads/images/${req.file.filename}` : null;
  
  const data = loadData();
  const newCase = {
    id: uuidv4(),
    dentistId,
    dentistName,
    description: description || '',
    diagnosis: diagnosis || '',
    treatment: treatment || '',
    imageUrl,
    createdAt: new Date().toISOString(),
    likes: [],
    comments: [],
    views: 0
  };
  data.cases.push(newCase);
  data.stats.totalCases++;
  saveData(data);
  res.json(newCase);
});

// Like case
app.post('/api/cases/:caseId/like', (req, res) => {
  const { caseId } = req.params;
  const { userId } = req.body;
  const data = loadData();
  const caseItem = data.cases.find(c => c.id === caseId);
  if (!caseItem) return res.status(404).json({ error: 'Case not found' });
  
  if (caseItem.likes.includes(userId)) {
    caseItem.likes = caseItem.likes.filter(id => id !== userId);
  } else {
    caseItem.likes.push(userId);
  }
  saveData(data);
  res.json({ likes: caseItem.likes.length });
});

// Comment on case
app.post('/api/cases/:caseId/comment', (req, res) => {
  const { caseId } = req.params;
  const { dentistId, dentistName, comment } = req.body;
  const data = loadData();
  const caseItem = data.cases.find(c => c.id === caseId);
  if (!caseItem) return res.status(404).json({ error: 'Case not found' });
  
  const newComment = {
    id: uuidv4(),
    dentistId,
    dentistName,
    comment,
    timestamp: new Date().toISOString()
  };
  caseItem.comments.push(newComment);
  saveData(data);
  
  // Notify case owner
  if (caseItem.dentistId !== dentistId) {
    io.to(caseItem.dentistId).emit('new_comment', { caseId, comment: newComment });
  }
  
  res.json(caseItem);
});

// Admin endpoints
app.get('/api/admin/stats', (req, res) => {
  const data = loadData();
  const stats = {
    totalUsers: data.users.length,
    totalMessages: data.messages.length,
    totalCases: data.cases.length,
    totalRooms: data.rooms.length,
    activeUsers: data.users.filter(u => u.online).length,
    usersPerSpecialty: {}
  };
  
  data.users.forEach(user => {
    if (user.specialty) {
      stats.usersPerSpecialty[user.specialty] = (stats.usersPerSpecialty[user.specialty] || 0) + 1;
    }
  });
  
  res.json(stats);
});

app.get('/api/admin/users', (req, res) => {
  const data = loadData();
  res.json(data.users);
});

app.delete('/api/admin/users/:id', (req, res) => {
  const { id } = req.params;
  const data = loadData();
  data.users = data.users.filter(u => u.id !== id);
  data.messages = data.messages.filter(m => m.from !== id && m.to !== id);
  data.cases = data.cases.filter(c => c.dentistId !== id);
  saveData(data);
  res.json({ success: true });
});

app.delete('/api/admin/cases/:id', (req, res) => {
  const { id } = req.params;
  const data = loadData();
  data.cases = data.cases.filter(c => c.id !== id);
  saveData(data);
  res.json({ success: true });
});

// Get notifications
app.get('/api/notifications/:userId', (req, res) => {
  const data = loadData();
  const notifications = data.notifications.filter(n => n.userId === req.params.userId);
  res.json(notifications);
});

// Mark notification as read
app.put('/api/notifications/:id/read', (req, res) => {
  const data = loadData();
  const notif = data.notifications.find(n => n.id === req.params.id);
  if (notif) notif.read = true;
  saveData(data);
  res.json({ success: true });
});

// ========== SOCKET.IO ==========
io.on('connection', (socket) => {
  console.log('New client connected');
  
  socket.on('user_online', (userId) => {
    socket.join(userId);
    const data = loadData();
    const user = data.users.find(u => u.id === userId);
    if (user) {
      user.online = true;
      user.lastSeen = new Date().toISOString();
      saveData(data);
      io.emit('user_status_change', { userId, online: true });
    }
  });
  
  socket.on('user_offline', (userId) => {
    const data = loadData();
    const user = data.users.find(u => u.id === userId);
    if (user) {
      user.online = false;
      user.lastSeen = new Date().toISOString();
      saveData(data);
      io.emit('user_status_change', { userId, online: false });
    }
  });
  
  socket.on('join_room', (roomId) => {
    socket.join(roomId);
  });
  
  socket.on('typing', ({ to, from }) => {
    io.to(to).emit('user_typing', { from });
  });
  
  socket.on('disconnect', () => {
    console.log('Client disconnected');
  });
});

// Serve frontend
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Initialize admin and start server
initAdmin().then(() => {
  server.listen(PORT, () => {
    console.log(`🚀 Dental Connect Server running at http://localhost:${PORT}`);
    console.log('📧 Admin: admin@dentalconnect.com');
    console.log('🔑 Password: admin123');
  });
});
