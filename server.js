'use strict';
require('dotenv').config();

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const QRCode = require('qrcode');
const mongoose = require('mongoose');
const MemberSubmission = require('./models/MemberSubmission');

mongoose.set('bufferCommands', false);

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '5mb' }));

// ─── MongoDB connect ─────────────────────────────────────────────────────────
if (process.env.MONGODB_URI) {
  mongoose
    .connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 5000,
    })
    .then(() => console.log('MongoDB connected'))
    .catch((err) => console.error('MongoDB connection error:', err));
} else {
  console.warn('MongoDB disabled: MONGODB_URI is not set');
}

function isMongoReady() {
  return mongoose.connection.readyState === 1;
}

function requireMongo(req, res, next) {
  if (!process.env.MONGODB_URI) {
    return res.status(503).json({
      error: 'Collection portal is not configured yet. MONGODB_URI is missing.',
    });
  }

  if (!isMongoReady()) {
    return res.status(503).json({
      error: 'Database is unavailable right now. Please try again shortly.',
    });
  }

  next();
}

app.get('/api/health/db', (req, res) => {
  const states = {
    0: 'disconnected',
    1: 'connected',
    2: 'connecting',
    3: 'disconnecting',
  };

  const readyState = mongoose.connection.readyState;
  res.json({
    mongoConfigured: Boolean(process.env.MONGODB_URI),
    readyState,
    state: states[readyState] || 'unknown',
  });
});

// ─── In-memory rooms ─────────────────────────────────────────────────────────
const rooms = new Map();

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from(
      { length: 4 },
      () => chars[Math.floor(Math.random() * chars.length)],
    ).join('');
  } while (rooms.has(code));
  return code;
}

// ─── MCQ generation ──────────────────────────────────────────────────────────
const DEPARTMENT_POOL = [
  'Operations',
  'Engineering',
  'Design',
  'Education',
  'Support',
  'Product',
  'Marketing',
  'Finance',
];
const HOMETOWN_POOL = [
  'Austin',
  'Denver',
  'Portland',
  'Chicago',
  'Seattle',
  'Atlanta',
  'Boston',
  'Phoenix',
];
const OCCUPATION_POOL = [
  'Civil Engineer',
  'Corporate Strategist',
  'Information Security Analyst',
  'Accountant',
  'Software Engineer',
  'Designer',
  'Entrepreneur',
  'Business Analyst',
  'Project Manager',
  'Cloud and Security Consultant',
  'Automotive Engineering Student',
  'Civil Engineering Student',
  'Computer Engineering Student',
  'Chemical Engineering Student',
  'Architect',
  'Real Estate Agent',
];

function generateFakeValue(correct, field) {
  const str = String(correct).trim();
  if (field === 'yearsOnTeam') {
    const num = parseInt(str) || 5;
    const offsets = shuffle([-4, -3, -2, -1, 1, 2, 3, 4, 5, 6]);
    for (const o of offsets) {
      const v = String(Math.max(1, num + o));
      if (v !== str) return v;
    }
  }
  if (field === 'joinedYear') {
    const year = parseInt(str) || 2010;
    const offsets = shuffle([-5, -4, -3, -2, -1, 1, 2, 3, 4, 5]);
    for (const o of offsets) {
      const v = String(year + o);
      if (v !== str) return v;
    }
  }
  if (field === 'department') {
    const pool = DEPARTMENT_POOL.filter(
      (d) => d.toLowerCase() !== str.toLowerCase(),
    );
    return pool[Math.floor(Math.random() * pool.length)];
  }
  if (field === 'hometown') {
    const pool = HOMETOWN_POOL.filter(
      (h) => h.toLowerCase() !== str.toLowerCase(),
    );
    return pool[Math.floor(Math.random() * pool.length)];
  }
  if (field === 'occupation') {
    const pool = OCCUPATION_POOL.filter(
      (o) => o.toLowerCase() !== str.toLowerCase(),
    );
    return pool[Math.floor(Math.random() * pool.length)];
  }
  return str + '*';
}

function generateOptions(members, currentIdx, field) {
  const correct = String(members[currentIdx].details[field] || '').trim();

  // For occupation, prefer curated alternatives if provided
  const member = members[currentIdx];
  const alts =
    field === 'occupation' && Array.isArray(member.occupationAlts)
      ? member.occupationAlts.filter(
          (a) => a && a.trim() && a.trim() !== correct,
        )
      : [];

  const wrongPool = [...new Set(alts.map((a) => a.trim()))];

  // Fill remaining slots from other members' values
  if (wrongPool.length < 3) {
    const others = members
      .filter((_, i) => i !== currentIdx)
      .map((m) => String(m.details[field] || '').trim())
      .filter((v) => v && v !== correct && !wrongPool.includes(v));
    for (const o of [...new Set(others)]) {
      if (wrongPool.length >= 3) break;
      wrongPool.push(o);
    }
  }

  // Fill remaining slots from fake value generator
  let attempts = 0;
  while (wrongPool.length < 3 && attempts < 30) {
    const fake = generateFakeValue(correct, field);
    if (fake && !wrongPool.includes(fake) && fake !== correct)
      wrongPool.push(fake);
    attempts++;
  }

  const wrongs = wrongPool.slice(0, 3);
  const options = shuffle([correct, ...wrongs]);
  return { options, correct };
}

const FIELD_QUESTIONS = {
  yearsOnTeam: (name) => `How many years has ${name} been on the team?`,
  department: (name) => `What department is ${name} in?`,
  hometown: (name) => `What is ${name}'s hometown?`,
  occupation: (name) => `What is ${name}'s occupation?`,
  joinedYear: (name) => `What year did ${name} join the team?`,
};
const FIELD_LABELS = {
  yearsOnTeam: 'Years on the team',
  department: 'Department',
  hometown: 'Hometown',
  occupation: 'Occupation',
  joinedYear: 'Year joined',
};
const DETAIL_FIELDS = [
  'yearsOnTeam',
  'department',
  'hometown',
  'occupation',
  'joinedYear',
];

function buildQuizQuestions(members, memberIdx) {
  const member = members[memberIdx];
  return DETAIL_FIELDS.filter((f) => {
    const v = (member.details[f] || '').toString().trim();
    return v !== '';
  }).map((f) => {
    const { options, correct } = generateOptions(members, memberIdx, f);
    return {
      field: f,
      label: FIELD_LABELS[f],
      question: FIELD_QUESTIONS[f](member.name),
      options,
      correct,
    };
  });
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
function getHostRoom(socket) {
  if (!socket.data.isHost) return null;
  return rooms.get(socket.data.roomCode) || null;
}
function getPlayerList(room) {
  return [...room.players.values()].sort((a, b) => b.score - a.score);
}
function sanitizeMember(member) {
  return {
    name: member.name,
    photo: member.photo || null,
    details: member.details,
    truths: member.truths,
    lie: member.lie,
  };
}

// ─── Socket.io ───────────────────────────────────────────────────────────────
io.on('connection', (socket) => {
  // ── HOST: Create room ──────────────────────────────────────────────────────
  socket.on('create-room', async (cb) => {
    const code = generateRoomCode();
    const room = {
      code,
      host: socket.id,
      players: new Map(),
      disconnectedPlayers: new Map(),
      pendingHostDestroyTimer: null,
      settings: { timerEnabled: true, timerSeconds: 15, defaultTruthsCount: 2 },
      members: [],
      state: 'lobby',
      currentMemberIdx: -1,
      playedMembers: [],
      currentQuestionIdx: 0,
      questions: [],
      currentAnswers: new Map(),
      currentVotes: new Map(),
      truthsLieStatements: [],
    };
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    socket.data.isHost = true;

    const baseUrl = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
    const joinUrl = `${baseUrl}/?room=${code}`;
    let qrDataUrl = '';
    try {
      qrDataUrl = await QRCode.toDataURL(joinUrl, { width: 200, margin: 2 });
    } catch (_) {}

    cb({ code, joinUrl, qrDataUrl });
  });

  // ── PLAYER: Join room ──────────────────────────────────────────────────────
  socket.on('join-room', ({ code, name }, cb) => {
    const upperCode = (code || '').toUpperCase().trim();
    const room = rooms.get(upperCode);
    if (!room)
      return cb({ error: 'Room not found. Check the code and try again.' });
    const trimmedName = (name || '').trim();
    if (!trimmedName) return cb({ error: 'Please enter your name.' });

    // Mid-game rejoin: restore a player who dropped during an active game
    if (room.state !== 'lobby') {
      const saved = room.disconnectedPlayers.get(trimmedName);
      if (!saved) return cb({ error: 'Game is already in progress.' });
      clearTimeout(saved.graceTimer);
      room.disconnectedPlayers.delete(trimmedName);
      room.players.set(socket.id, {
        id: socket.id,
        name: trimmedName,
        score: saved.score,
      });
      socket.join(upperCode);
      socket.data.roomCode = upperCode;
      socket.data.playerName = trimmedName;
      io.to(upperCode).emit('players-update', getPlayerList(room));
      return cb({
        success: true,
        rejoined: true,
        score: saved.score,
        state: room.state,
        settings: room.settings,
        name: trimmedName,
      });
    }

    if (room.players.size >= 15)
      return cb({ error: 'Room is full (max 15 players).' });

    room.players.set(socket.id, { id: socket.id, name: trimmedName, score: 0 });
    socket.join(upperCode);
    socket.data.roomCode = upperCode;
    socket.data.playerName = trimmedName;

    io.to(upperCode).emit('players-update', getPlayerList(room));
    cb({ success: true, settings: room.settings, name: trimmedName });
  });

  // ── HOST: Update settings ──────────────────────────────────────────────────
  socket.on('update-settings', ({ settings }) => {
    const room = getHostRoom(socket);
    if (!room) return;
    room.settings = { ...room.settings, ...settings };
  });

  // ── HOST: Update member list ───────────────────────────────────────────────
  socket.on('update-members', ({ members }) => {
    const room = getHostRoom(socket);
    if (!room) return;
    room.members = members;
  });

  // ── HOST: Start game ───────────────────────────────────────────────────────
  socket.on('start-game', () => {
    const room = getHostRoom(socket);
    if (!room || room.members.length === 0) return;
    room.state = 'board';
    room.playedMembers = [];
    room.players.forEach((p) => {
      p.score = 0;
    });
    io.to(room.code).emit('game-started', {
      settings: room.settings,
      memberCount: room.members.length,
      memberNames: room.members.map((m) => m.name),
    });
  });

  // ── HOST: Roll dice ────────────────────────────────────────────────────────
  socket.on('roll-dice', (cb) => {
    const room = getHostRoom(socket);
    if (!room || room.state !== 'board') return;

    const unplayed = room.members
      .map((_, i) => i)
      .filter((i) => !room.playedMembers.includes(i));
    if (unplayed.length === 0) {
      room.state = 'end';
      io.to(room.code).emit('game-ended', { scores: getPlayerList(room) });
      return;
    }

    const memberIdx = unplayed[Math.floor(Math.random() * unplayed.length)];
    room.currentMemberIdx = memberIdx;
    room.state = 'quiz';
    room.currentAnswers = new Map();
    room.questions = buildQuizQuestions(room.members, memberIdx);
    room.currentQuestionIdx = 0;

    const member = room.members[memberIdx];
    const payload = {
      memberIdx,
      name: member.name,
      photo: member.photo || null,
      totalQuestions: room.questions.length,
    };
    io.to(room.code).emit('member-selected', payload);
    if (cb) cb(payload);
  });

  // ── HOST: Send current question to all ────────────────────────────────────
  socket.on('start-question', () => {
    const room = getHostRoom(socket);
    if (!room) return;
    room.currentAnswers = new Map();
    const q = room.questions[room.currentQuestionIdx];
    if (!q) return;
    io.to(room.code).emit('question', {
      questionIdx: room.currentQuestionIdx,
      totalQuestions: room.questions.length,
      question: q.question,
      options: q.options,
      timer: room.settings.timerEnabled ? room.settings.timerSeconds : null,
    });
  });

  // ── PLAYER: Submit MCQ answer ──────────────────────────────────────────────
  socket.on('submit-answer', ({ answer }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.state !== 'quiz') return;
    if (room.currentAnswers.has(socket.id)) return;
    room.currentAnswers.set(socket.id, { answer, time: Date.now() });

    io.to(room.host).emit('answer-update', {
      count: room.currentAnswers.size,
      total: room.players.size,
    });
    if (room.currentAnswers.size >= room.players.size)
      io.to(room.host).emit('all-answered');
  });

  // ── HOST: Reveal question answer ───────────────────────────────────────────
  socket.on('reveal-question', () => {
    const room = getHostRoom(socket);
    if (!room) return;
    const q = room.questions[room.currentQuestionIdx];
    if (!q) return;

    const questionStartTime = Date.now(); // approximate
    const results = {};
    room.players.forEach((player, sid) => {
      const entry = room.currentAnswers.get(sid);
      const correct = entry && entry.answer === q.correct;
      let points = 0;
      if (correct) {
        points = 10;
        if (room.settings.timerEnabled && entry) {
          const elapsed = Math.min(
            (Date.now() - entry.time) / 1000,
            room.settings.timerSeconds,
          );
          const fraction = 1 - elapsed / room.settings.timerSeconds;
          points += Math.round(5 * fraction);
        }
        player.score += points;
      }
      results[sid] = {
        correct,
        answer: entry ? entry.answer : null,
        name: player.name,
        points,
      };
    });

    io.to(room.code).emit('question-revealed', {
      correct: q.correct,
      field: q.field,
      label: q.label,
      results,
      scores: getPlayerList(room),
    });
  });

  // ── HOST: Advance to next question or profile reveal ───────────────────────
  socket.on('next-question', () => {
    const room = getHostRoom(socket);
    if (!room) return;
    room.currentQuestionIdx++;

    if (room.currentQuestionIdx >= room.questions.length) {
      const member = room.members[room.currentMemberIdx];
      io.to(room.code).emit('profile-reveal', {
        member: sanitizeMember(member),
        scores: getPlayerList(room),
      });
    } else {
      room.currentAnswers = new Map();
      const q = room.questions[room.currentQuestionIdx];
      io.to(room.code).emit('question', {
        questionIdx: room.currentQuestionIdx,
        totalQuestions: room.questions.length,
        question: q.question,
        options: q.options,
        timer: room.settings.timerEnabled ? room.settings.timerSeconds : null,
      });
    }
  });

  // ── HOST: Start truths & lie round ─────────────────────────────────────────
  socket.on('start-truths-lie', () => {
    const room = getHostRoom(socket);
    if (!room) return;
    room.state = 'truths-lie';
    room.currentVotes = new Map();

    const member = room.members[room.currentMemberIdx];
    const raw = [
      ...member.truths.map((t) => ({ text: t, isLie: false })),
      { text: member.lie, isLie: true },
    ];
    const statements = shuffle(raw);
    room.truthsLieStatements = statements;

    io.to(room.code).emit('truths-lie-start', {
      memberName: member.name,
      memberPhoto: member.photo || null,
      statements: statements.map((s) => s.text),
    });
  });

  // ── PLAYER: Submit truths & lie vote ───────────────────────────────────────
  socket.on('submit-vote', ({ position }) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || room.state !== 'truths-lie') return;
    if (room.currentVotes.has(socket.id)) return;
    room.currentVotes.set(socket.id, position);

    io.to(room.host).emit('vote-update', {
      count: room.currentVotes.size,
      total: room.players.size,
    });
    if (room.currentVotes.size >= room.players.size)
      io.to(room.host).emit('all-voted');
  });

  // ── HOST: Reveal truths & lie answer ───────────────────────────────────────
  socket.on('reveal-vote', () => {
    const room = getHostRoom(socket);
    if (!room) return;
    const liePosition = room.truthsLieStatements.findIndex((s) => s.isLie);

    const results = {};
    room.players.forEach((player, sid) => {
      const vote = room.currentVotes.get(sid);
      const correct = vote === liePosition;
      if (correct) player.score += 20;
      results[sid] = {
        correct,
        voted: vote !== undefined ? vote : null,
        name: player.name,
      };
    });

    io.to(room.code).emit('vote-revealed', {
      liePosition,
      statements: room.truthsLieStatements.map((s) => ({
        text: s.text,
        isLie: s.isLie,
      })),
      results,
      scores: getPlayerList(room),
    });
  });

  // ── HOST: Finish current member, cycle back to board ──────────────────────
  socket.on('finish-member', () => {
    const room = getHostRoom(socket);
    if (!room) return;
    room.playedMembers.push(room.currentMemberIdx);

    if (room.playedMembers.length >= room.members.length) {
      room.state = 'end';
      io.to(room.code).emit('game-ended', { scores: getPlayerList(room) });
    } else {
      room.state = 'board';
      io.to(room.code).emit('return-to-board', {
        playedMembers: room.playedMembers,
        remaining: room.members.length - room.playedMembers.length,
      });
    }
  });

  // ── HOST: Reset game ───────────────────────────────────────────────────────
  socket.on('reset-game', () => {
    const room = getHostRoom(socket);
    if (!room) return;
    room.state = 'lobby';
    room.playedMembers = [];
    room.currentMemberIdx = -1;
    room.players.forEach((p) => {
      p.score = 0;
    });
    io.to(room.code).emit('game-reset');
  });

  // ── HOST: Rejoin after reconnect ──────────────────────────────────────────
  socket.on('rejoin-host', async ({ code }, cb) => {
    const upperCode = (code || '').toUpperCase().trim();
    const room = rooms.get(upperCode);
    if (!room || !room.pendingHostDestroyTimer) {
      if (cb) cb({ error: 'Room not found or session expired.' });
      return;
    }
    clearTimeout(room.pendingHostDestroyTimer);
    room.pendingHostDestroyTimer = null;
    room.host = socket.id;
    socket.join(upperCode);
    socket.data.roomCode = upperCode;
    socket.data.isHost = true;

    const baseUrl = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
    const joinUrl = `${baseUrl}/?room=${room.code}`;
    let qrDataUrl = '';
    try {
      qrDataUrl = await QRCode.toDataURL(joinUrl, { width: 200, margin: 2 });
    } catch (_) {}

    io.to(upperCode).emit('host-rejoined');
    if (cb)
      cb({
        success: true,
        code: room.code,
        joinUrl,
        qrDataUrl,
        state: room.state,
        members: room.members,
        settings: room.settings,
        playedMembers: room.playedMembers,
        currentMemberIdx: room.currentMemberIdx,
        players: getPlayerList(room),
      });
  });

  // ── Disconnect ─────────────────────────────────────────────────────────────
  socket.on('disconnect', () => {
    if (socket.data.isHost && socket.data.roomCode) {
      const room = rooms.get(socket.data.roomCode);
      if (room && !room.pendingHostDestroyTimer) {
        const code = socket.data.roomCode;
        room.pendingHostDestroyTimer = setTimeout(() => {
          io.to(code).emit('host-disconnected');
          rooms.delete(code);
        }, 30000);
        io.to(socket.data.roomCode).emit('host-reconnecting');
      }
    } else if (socket.data.roomCode) {
      const room = rooms.get(socket.data.roomCode);
      if (room) {
        const player = room.players.get(socket.id);
        if (player) {
          const pName = player.name;
          const pScore = player.score;
          const code = room.code;
          const graceTimer = setTimeout(() => {
            room.disconnectedPlayers.delete(pName);
            const newTotal = room.players.size;
            io.to(code).emit('players-update', getPlayerList(room));
            if (room.host && newTotal > 0) {
              io.to(room.host).emit('answer-update', {
                count: room.currentAnswers.size,
                total: newTotal,
              });
              if (room.state === 'quiz' && room.currentAnswers.size >= newTotal)
                io.to(room.host).emit('all-answered');
              else if (
                room.state === 'truths-lie' &&
                room.currentVotes.size >= newTotal
              )
                io.to(room.host).emit('all-voted');
            }
          }, 60000);
          room.disconnectedPlayers.set(pName, { score: pScore, graceTimer });
          room.players.delete(socket.id);
          const newTotal = room.players.size;
          io.to(code).emit('players-update', getPlayerList(room));
          if (room.host) {
            io.to(room.host).emit('answer-update', {
              count: room.currentAnswers.size,
              total: newTotal,
            });
            if (newTotal > 0) {
              if (room.state === 'quiz' && room.currentAnswers.size >= newTotal)
                io.to(room.host).emit('all-answered');
              else if (
                room.state === 'truths-lie' &&
                room.currentVotes.size >= newTotal
              )
                io.to(room.host).emit('all-voted');
            }
          }
        }
      }
    }
  });
});

// ─── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;

// ─── Collection Portal REST API ──────────────────────────────────────────────
function requireAdmin(req, res, next) {
  const token = req.headers['x-admin-token'] || req.query.token;
  if (!process.env.ADMIN_TOKEN || token !== process.env.ADMIN_TOKEN) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

// POST /api/collect/submit  — anyone can submit
app.post('/api/collect/submit', requireMongo, async (req, res) => {
  try {
    const { name, photo, details, truths, lie, occupationAlts } = req.body;
    if (!name || !lie || !Array.isArray(truths) || truths.length < 1) {
      return res
        .status(400)
        .json({ error: 'name, lie, and at least one truth are required.' });
    }
    const doc = new MemberSubmission({
      name,
      photo: photo || null,
      details: details || {},
      truths,
      lie,
      occupationAlts: Array.isArray(occupationAlts)
        ? occupationAlts.slice(0, 3)
        : [],
    });
    await doc.save();
    res.json({ ok: true, id: doc._id });
  } catch (err) {
    console.error('submit error', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// GET /api/collect/list  — admin only
app.get('/api/collect/list', requireAdmin, requireMongo, async (req, res) => {
  try {
    const docs = await MemberSubmission.find({}, '-photo').sort({
      createdAt: -1,
    });
    res.json(docs);
  } catch (err) {
    console.error('list error', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// GET /api/collect/export  — admin only, returns approved as game-ready JSON
app.get('/api/collect/export', requireAdmin, requireMongo, async (req, res) => {
  try {
    const docs = await MemberSubmission.find({ status: 'approved' });
    const exportData = docs.map((d) => ({
      name: d.name,
      photo: d.photo || null,
      details: d.details,
      truths: d.truths,
      lie: d.lie,
      occupationAlts: d.occupationAlts || [],
    }));
    res.setHeader('Content-Disposition', 'attachment; filename="members.json"');
    res.setHeader('Content-Type', 'application/json');
    res.send(JSON.stringify(exportData, null, 2));
  } catch (err) {
    console.error('export error', err);
    res
      .status(500)
      .json({ error: 'Export failed. Check server logs for details.' });
  }
});

// GET /api/collect/:id  — admin only (includes photo)
app.get('/api/collect/:id', requireAdmin, requireMongo, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ error: 'Invalid submission id.' });
    }
    const doc = await MemberSubmission.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found.' });
    res.json(doc);
  } catch (err) {
    console.error('detail error', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

// PATCH /api/collect/:id/status  — admin only
app.patch(
  '/api/collect/:id/status',
  requireAdmin,
  requireMongo,
  async (req, res) => {
    try {
      if (!mongoose.isValidObjectId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid submission id.' });
      }
      const { status } = req.body;
      if (!['pending', 'approved', 'rejected'].includes(status)) {
        return res.status(400).json({ error: 'Invalid status.' });
      }
      const doc = await MemberSubmission.findByIdAndUpdate(
        req.params.id,
        { status },
        { returnDocument: 'after', select: '-photo' },
      );
      if (!doc) return res.status(404).json({ error: 'Not found.' });
      res.json(doc);
    } catch (err) {
      console.error('status update error', err);
      res.status(500).json({ error: 'Server error.' });
    }
  },
);

// PATCH /api/collect/:id/alts  — admin only, update occupation alternatives
app.patch(
  '/api/collect/:id/alts',
  requireAdmin,
  requireMongo,
  async (req, res) => {
    try {
      if (!mongoose.isValidObjectId(req.params.id)) {
        return res.status(400).json({ error: 'Invalid submission id.' });
      }
      const { occupationAlts } = req.body;
      if (!Array.isArray(occupationAlts) || occupationAlts.length > 3) {
        return res.status(400).json({
          error: 'occupationAlts must be an array of up to 3 strings.',
        });
      }
      const cleaned = occupationAlts
        .map((a) => String(a || '').trim())
        .filter(Boolean)
        .slice(0, 3);
      const doc = await MemberSubmission.findByIdAndUpdate(
        req.params.id,
        { occupationAlts: cleaned },
        { returnDocument: 'after', select: '-photo' },
      );
      if (!doc) return res.status(404).json({ error: 'Not found.' });
      res.json(doc);
    } catch (err) {
      console.error('alts update error', err);
      res.status(500).json({ error: 'Server error.' });
    }
  },
);

server.listen(PORT, () =>
  console.log(
    `\n🎮  Know Thy Teammate running → http://localhost:${PORT}\n   Host: http://localhost:${PORT}/host.html\n`,
  ),
);
